import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, type Context as ChordContext } from "nano-chord/context";
import type { JsonValue } from "nano-chord/delta";
import type {
	AssistantMessageEvent,
	Context as LlmContext,
	Message as LlmMessage,
	Models,
	ToolCall,
} from "nano-pi-ai";
import type { TelemetryContext } from "nano-pi-telemetry";
import { defineDoc } from "../documents.ts";
import {
	AssistantEntry,
	type AssistantEntryData,
	type PersistedToolCall,
	ResetEntry,
	type ResetEntryData,
	ToolResultEntry,
	type ToolResultEntryData,
	UserEntry,
	type UserEntryData,
} from "../entries.ts";
import { Session } from "../session/session.ts";
import { defineTask } from "../tasks.ts";
import type {
	ConversationId,
	EntryId,
	EntryRecord,
	ForkConversationOptions,
	Storage,
	TaskId,
	Transaction,
} from "../types.ts";
import { AgentDoc, type AgentState } from "./agent.ts";
import { type LiveListener, LiveStreamHub, type LiveStreamOptions } from "./live.ts";
import { buildSystemPrompt, createRegistry, runRegisteredTool } from "./registry.ts";
import { Scheduler } from "./scheduler.ts";
import { decideSubmissionAdmission } from "./submissions.ts";
import { traceDurableOperation } from "./telemetry.ts";
import type { NestedToolExecutionResult, Registry, WhenBusyPolicy } from "./types.ts";

/** 单个持久化提交的状态快照。 */
export type SubmissionRecord = {
	id: string;
	conversationId: ConversationId;
	taskId: TaskId;
	status: "running" | "done" | "aborted" | "failed";
	answerEntryId?: EntryId;
	error?: string;
};

/** 对话级提交与转向队列的持久化状态文档。 */
type ConversationSubmissionState = {
	activeSubmissionId: string | null;
	byRequestId: { [requestId: string]: string };
	submissions: { [submissionId: string]: SubmissionRecord };
	pendingSteers: string[];
	queuedInputs: { submissionId: string; content: string }[];
};

const SubmissionStateDoc = defineDoc<ConversationSubmissionState>("pi.submissions", {
	scope: "conversation",
	history: "latest",
	fork: "empty",
	initial: () => ({
		activeSubmissionId: null,
		byRequestId: {},
		submissions: {},
		pendingSteers: [],
		queuedInputs: [],
	}),
});

/** 打开 `Harness` 时的配置选项。 */
export type HarnessOpenOptions = {
	readonly models: Models;
	readonly registry?: Registry;
	/** 实时流式推送与延迟落盘配置；传入后启用 `pi.live` 延迟落盘合并器。 */
	readonly live?: LiveStreamOptions;
	/** 可选的遥测上下文（来自 `nano-pi-telemetry`），用于记录 content-free 全链路追踪。 */
	readonly telemetry?: TelemetryContext;
	/** 可选的流式事件观察回调，便于 CLI 实时渲染 `[Thinking]` 与 `[Assistant]` 输出。 */
	readonly onStreamEvent?: (conversationId: ConversationId, event: AssistantMessageEvent) => void;
};

/** 创建或获取根对话时的配置选项。 */
export type RootConversationOptions = {
	readonly id?: ConversationId;
	readonly agent: {
		readonly model: { readonly provider: string; readonly modelId: string };
		readonly systemPrompt?: string;
	};
};

/** 向对话提交用户输入时的参数。 */
export type SubmitInput = {
	readonly type: "input";
	readonly content: string;
	readonly requestId?: string;
	readonly whenBusy?: WhenBusyPolicy;
};

/** 提交终结后的规范化结果。 */
export type SettledSubmission =
	| {
			readonly id: string;
			readonly status: "done";
			readonly answerEntryId?: EntryId;
			readonly steered?: boolean;
	  }
	| { readonly id: string; readonly status: "aborted" }
	| { readonly id: string; readonly status: "failed"; readonly error: string };

/** 提交句柄：支持等待提交终结或主动中断。 */
export type SubmissionHandle = {
	readonly id: string;
	readonly taskId: TaskId;
	readonly reused: boolean;
	readonly steered: boolean;
	wait(ctx?: ChordContext): Promise<SettledSubmission>;
	abort(ctx?: ChordContext): Promise<void>;
};

/** 面向单场对话的 `Harness` 句柄。 */
export type HarnessConversation = {
	readonly id: ConversationId;
	submit(input: SubmitInput, ctx?: ChordContext): Promise<SubmissionHandle>;
	reset(handoff: string, ctx?: ChordContext): Promise<EntryRecord<ResetEntryData>>;
	fork(options?: ForkConversationOptions, ctx?: ChordContext): Promise<HarnessConversation>;
	entries(ctx?: ChordContext): Promise<EntryRecord[]>;
	commit<T>(fn: (tx: Transaction) => T, ctx?: ChordContext): Promise<T>;
};

type GenerationInput = {
	readonly conversationId: ConversationId;
};

type GenerationOutput = {
	readonly entryId: EntryId;
	readonly toolCalls: PersistedToolCall[];
	readonly stopReason: string;
};

type ToolTaskInput = {
	readonly conversationId: ConversationId;
	readonly toolCall: PersistedToolCall;
	readonly nested?: boolean;
};

type ToolTaskOutput =
	| {
			readonly kind: "model";
			readonly entryId: EntryId;
			readonly isError: boolean;
	  }
	| {
			readonly kind: "nested";
			readonly output: string;
			readonly isError: boolean;
	  };

type TurnTaskInput = {
	readonly conversationId: ConversationId;
	readonly submissionId: string;
};

type TurnTaskState = {
	readonly round: number;
	readonly generationTaskId?: TaskId;
	readonly toolTaskIds: readonly TaskId[];
	readonly lastAnswerEntryId?: EntryId;
};

type TurnTaskOutput = {
	readonly answerEntryId?: EntryId;
};

/** 从对话条目历史中截取最近一次 `ResetEntry` 之后的消息，组装成 `nano-pi-ai` 的 `Context`。 */
function buildLlmContext(
	entries: readonly EntryRecord[],
	agent: AgentState,
	registry: Registry,
	conversationId: ConversationId,
): LlmContext {
	let startIndex = 0;
	let handoff: string | undefined;
	for (let i = entries.length - 1; i >= 0; i -= 1) {
		const entry = entries[i];
		if (entry?.type === ResetEntry.type) {
			startIndex = i + 1;
			handoff = (entry.data as ResetEntryData).handoff;
			break;
		}
	}

	const messages: LlmMessage[] = [];
	if (handoff) {
		messages.push({
			role: "user",
			content: `[上下文交接摘要]\n${handoff}`,
			timestamp: Date.now(),
		});
	}

	for (let i = startIndex; i < entries.length; i += 1) {
		const entry = entries[i];
		if (!entry) continue;
		if (entry.type === UserEntry.type) {
			const data = entry.data as UserEntryData;
			messages.push({ role: "user", content: data.content, timestamp: entry.commit });
		} else if (entry.type === AssistantEntry.type) {
			const data = entry.data as AssistantEntryData;
			const content: (
				| { type: "thinking"; thinking: string }
				| { type: "text"; text: string }
				| ToolCall
			)[] = [];
			if (data.thinking) {
				content.push({ type: "thinking", thinking: data.thinking });
			}
			if (data.content) {
				content.push({ type: "text", text: data.content });
			}
			for (const call of data.toolCalls ?? []) {
				content.push({
					type: "toolCall",
					id: call.id,
					name: call.name,
					arguments: call.arguments as Record<string, unknown>,
				});
			}
			messages.push({
				role: "assistant",
				content,
				api: "openai-completions",
				provider: agent.provider,
				model: agent.modelId,
				stopReason: (data.stopReason as "stop" | "length" | "toolUse" | "error") ?? "stop",
				timestamp: entry.commit,
			});
		} else if (entry.type === ToolResultEntry.type) {
			const data = entry.data as ToolResultEntryData;
			messages.push({
				role: "toolResult",
				toolCallId: data.toolCallId,
				toolName: data.toolName,
				content: [{ type: "text", text: data.content }],
				isError: data.isError,
				timestamp: entry.commit,
			});
		}
	}

	const snapshot = registry.snapshot();
	const tools = snapshot.aiTools();
	return {
		systemPrompt: buildSystemPrompt(snapshot, agent.systemPrompt, conversationId),
		messages,
		...(tools.length > 0 ? { tools } : {}),
	};
}

/**
 * 持久化 Agent 运行时总控（`Harness`）。
 *
 * 将 `Session`（单调提交线）、`Scheduler`（持久化任务状态机）、`Models`（`nano-pi-ai`）
 * 与 `Registry`（扩展、工具与守卫钩子）整合为统一的对话执行入口。
 */
export class Harness {
	readonly session: Session;
	readonly scheduler: Scheduler;
	readonly registry: Registry;
	private readonly models: Models;
	private readonly liveHub?: LiveStreamHub;
	private readonly telemetry?: TelemetryContext;
	private readonly onStreamEvent?: (
		conversationId: ConversationId,
		event: AssistantMessageEvent,
	) => void;
	private readonly generationTaskDef;
	private readonly toolTaskDef;
	private readonly turnTaskDef;

	private constructor(session: Session, options: HarnessOpenOptions) {
		this.session = session;
		this.scheduler = new Scheduler(session);
		this.models = options.models;
		this.registry = options.registry ?? createRegistry();
		this.liveHub = options.live ? new LiveStreamHub(session, options.live) : undefined;
		this.telemetry = options.telemetry;
		this.onStreamEvent = options.onStreamEvent;

		// 1. 内置模型生成任务：流式调用 nano-pi-ai 并把完整 AssistantEntry 原子落盘。
		this.generationTaskDef = defineTask<GenerationInput, null, GenerationOutput>("pi.generation", {
			initialPhase: "stream",
			phases: {
				stream: async (task, runtime) => {
					const { conversationId } = task.input;
					const { agent, entries } = await runtime.commit((tx) => ({
						agent: tx.doc(AgentDoc, conversationId),
						entries: tx.entries(conversationId),
					}));

					const model = this.models.getModel(agent.provider, agent.modelId);
					if (!model) {
						return {
							kind: "fail",
							error: `未找到模型 "${agent.provider}/${agent.modelId}"。`,
						};
					}

					const runGeneration = async (span?: {
						setAttributes(attrs: Record<string, string | number | boolean>): void;
					}) => {
						const llmContext = buildLlmContext(entries, agent, this.registry, conversationId);
						const stream = this.models.stream(model, llmContext, {
							signal: runtime.signal,
						});

						let liveThinking = "";
						let liveText = "";
						try {
							for await (const event of stream) {
								this.onStreamEvent?.(conversationId, event);
								if (this.liveHub) {
									if (event.type === "thinking_delta") {
										liveThinking += event.delta;
										this.liveHub.push(conversationId, {
											active: true,
											thinking: liveThinking,
											text: liveText,
										});
									} else if (event.type === "text_delta") {
										liveText += event.delta;
										this.liveHub.push(conversationId, {
											active: true,
											thinking: liveThinking,
											text: liveText,
										});
									}
								}
							}
						} finally {
							if (this.liveHub) {
								await this.liveHub.finish(conversationId);
							}
						}

						const finalMessage = await stream.result();
						span?.setAttributes({
							"durable.stop_reason": finalMessage.stopReason,
						});
						return finalMessage;
					};

					const finalMessage = this.telemetry
						? await traceDurableOperation(
								this.telemetry,
								"durable.generation",
								{
									"durable.conversation_id": conversationId,
									"durable.task_id": runtime.taskId,
									"durable.provider": agent.provider,
									"durable.model_id": agent.modelId,
								},
								(span) => runGeneration(span),
							)
						: await runGeneration();
					if (finalMessage.stopReason === "aborted") {
						throw new Error("模型生成已中止。");
					}
					if (finalMessage.stopReason === "error") {
						return {
							kind: "fail",
							error: finalMessage.errorMessage ?? "模型生成失败。",
						};
					}

					const thinkingParts: string[] = [];
					const textParts: string[] = [];
					const toolCalls: PersistedToolCall[] = [];
					for (const block of finalMessage.content) {
						if (block.type === "thinking") {
							thinkingParts.push(block.thinking);
						} else if (block.type === "text") {
							textParts.push(block.text);
						} else if (block.type === "toolCall") {
							toolCalls.push({
								id: block.id,
								name: block.name,
								arguments: block.arguments as { [key: string]: JsonValue },
							});
						}
					}

					const entry = await runtime.commit((tx) =>
						tx.appendEntry(AssistantEntry, conversationId, {
							content: textParts.join("\n"),
							...(thinkingParts.length > 0 ? { thinking: thinkingParts.join("") } : {}),
							...(toolCalls.length > 0 ? { toolCalls } : {}),
							stopReason: finalMessage.stopReason,
						}),
					);

					return {
						kind: "complete",
						output: {
							entryId: entry.id,
							toolCalls,
							stopReason: finalMessage.stopReason,
						},
					};
				},
			},
		});

		// 2. 内置工具执行任务：Schema 校验 -> beforeTool 守卫链 -> 执行工具 -> 写入 ToolResultEntry（或作为嵌套子任务返回结果）。
		this.toolTaskDef = defineTask<ToolTaskInput, null, ToolTaskOutput>("pi.tool", {
			initialPhase: "execute",
			phases: {
				execute: async (task, runtime) => {
					const { conversationId, toolCall, nested } = task.input;
					const snapshot = this.registry.snapshot();
					// 嵌套工具调用通道：通过 Scheduler 派生归属于当前父任务的持久化子 ToolTask，
					// 使子调用共享参数校验、beforeTool 守卫链以及父任务的级联取消语义。
					const executeTool = async (
						name: string,
						args: Record<string, unknown>,
						options?: { readonly signal?: AbortSignal },
					): Promise<NestedToolExecutionResult> => {
						const childCallId = `nested-${randomUUID()}`;
						const child = await this.scheduler.spawn(
							this.toolTaskDef,
							{
								conversationId,
								toolCall: {
									id: childCallId,
									name,
									arguments: args as { [key: string]: JsonValue },
								},
								nested: true,
							},
							{
								ownership: { kind: "task", taskId: runtime.taskId },
							},
						);

						const externalSignal = options?.signal;
						const onExternalAbort = () => {
							void this.scheduler.cancel(child.id);
						};
						if (externalSignal) {
							if (externalSignal.aborted) {
								await this.scheduler.cancel(child.id);
							} else {
								externalSignal.addEventListener("abort", onExternalAbort, { once: true });
							}
						}

						try {
							const settled = await this.scheduler.waitForTask(child.id);
							if (settled.status === "completed") {
								const out = settled.output as ToolTaskOutput | null;
								if (out && out.kind === "nested") {
									return { taskId: child.id, output: out.output, isError: out.isError };
								}
							}
							if (settled.status === "cancelled") {
								return { taskId: child.id, output: "嵌套工具调用已取消。", isError: true };
							}
							return {
								taskId: child.id,
								output: settled.error ?? "嵌套工具调用失败。",
								isError: true,
							};
						} finally {
							externalSignal?.removeEventListener("abort", onExternalAbort);
						}
					};

					const runTool = async (span?: {
						setAttributes(attrs: Record<string, string | number | boolean>): void;
					}) => {
						const result = await runRegisteredTool(
							snapshot,
							{
								toolCallId: toolCall.id,
								toolName: toolCall.name,
								arguments: toolCall.arguments as Record<string, unknown>,
								conversationId,
							},
							{
								conversationId,
								callId: toolCall.id,
								session: this.session,
								registry: snapshot,
								signal: runtime.signal,
								executeTool,
							},
						);
						span?.setAttributes({ "durable.tool_is_error": result.isError });
						return result;
					};

					const { output: resultText, isError } = this.telemetry
						? await traceDurableOperation(
								this.telemetry,
								"durable.tool",
								{
									"durable.conversation_id": conversationId,
									"durable.task_id": runtime.taskId,
									"durable.tool_name": toolCall.name,
								},
								(span) => runTool(span),
							)
						: await runTool();

					if (nested) {
						return {
							kind: "complete",
							output: { kind: "nested", output: resultText, isError },
						};
					}

					const entry = await runtime.commit((tx) =>
						tx.appendEntry(ToolResultEntry, conversationId, {
							toolCallId: toolCall.id,
							toolName: toolCall.name,
							content: resultText,
							isError,
						}),
					);

					return {
						kind: "complete",
						output: { kind: "model", entryId: entry.id, isError },
					};
				},
			},
		});

		// 3. 内置对话回合任务：循环调度 GenerationTask 与 ToolTask，并在回合节点消化 steer / queue。
		this.turnTaskDef = defineTask<TurnTaskInput, TurnTaskState, TurnTaskOutput>("pi.turn", {
			initialPhase: "generate",
			initialState: () => ({ round: 0, toolTaskIds: [] }),
			phases: {
				generate: async (task, runtime) => {
					const genTask = await runtime.commit((tx) =>
						tx.spawnTask(
							this.generationTaskDef,
							{ conversationId: task.input.conversationId },
							{
								ownership: { kind: "task", taskId: runtime.taskId },
								conversationId: task.input.conversationId,
							},
						),
					);
					return {
						kind: "wait",
						phase: "afterGenerate",
						wait: { kind: "allSettled", taskIds: [genTask.id] },
						state: {
							...task.state,
							round: task.state.round + 1,
							generationTaskId: genTask.id,
							toolTaskIds: [],
						},
					};
				},

				afterGenerate: async (task, runtime) => {
					const genId = task.state.generationTaskId;
					if (!genId) {
						return { kind: "fail", error: "缺少 generationTaskId。" };
					}
					const [outcome] = await runtime.outcomes([genId]);
					if (!outcome || outcome.status !== "completed") {
						const errMsg = outcome?.status === "failed" ? outcome.error : "模型生成已取消。";
						await this.finalizeSubmission(
							runtime,
							task.input.conversationId,
							task.input.submissionId,
							outcome?.status === "cancelled" ? "aborted" : "failed",
							undefined,
							errMsg,
						);
						return { kind: "fail", error: errMsg };
					}

					const genOutput = outcome.output as GenerationOutput;
					if (genOutput.toolCalls.length > 0) {
						const toolTaskIds = await runtime.commit((tx) =>
							genOutput.toolCalls.map(
								(toolCall) =>
									tx.spawnTask(
										this.toolTaskDef,
										{ conversationId: task.input.conversationId, toolCall },
										{
											ownership: { kind: "task", taskId: runtime.taskId },
											conversationId: task.input.conversationId,
										},
									).id,
							),
						);
						return {
							kind: "wait",
							phase: "afterTools",
							wait: { kind: "allSettled", taskIds: toolTaskIds },
							state: {
								...task.state,
								toolTaskIds,
								lastAnswerEntryId: genOutput.entryId,
							},
						};
					}

					// 没有工具调用时，检查是否有运行中注入的 steer 转向指令需要继续响应。
					const steered = await runtime.commit((tx) => {
						const state = tx.doc(SubmissionStateDoc, task.input.conversationId);
						if (state.pendingSteers.length === 0) return false;
						for (const content of state.pendingSteers) {
							tx.appendEntry(UserEntry, task.input.conversationId, { content });
						}
						tx.setDoc(
							SubmissionStateDoc,
							{ ...state, pendingSteers: [] },
							task.input.conversationId,
						);
						return true;
					});

					if (steered) {
						return {
							kind: "next",
							phase: "generate",
							state: { ...task.state, lastAnswerEntryId: genOutput.entryId },
						};
					}

					await this.finalizeSubmission(
						runtime,
						task.input.conversationId,
						task.input.submissionId,
						"done",
						genOutput.entryId,
					);
					return {
						kind: "complete",
						output: { answerEntryId: genOutput.entryId },
					};
				},

				afterTools: async (task, runtime) => {
					// 工具全部结束后，若期间有 steer 转向指令，顺手注入对话再进入下一轮模型生成。
					await runtime.commit((tx) => {
						const state = tx.doc(SubmissionStateDoc, task.input.conversationId);
						if (state.pendingSteers.length === 0) return;
						for (const content of state.pendingSteers) {
							tx.appendEntry(UserEntry, task.input.conversationId, { content });
						}
						tx.setDoc(
							SubmissionStateDoc,
							{ ...state, pendingSteers: [] },
							task.input.conversationId,
						);
					});
					return { kind: "next", phase: "generate", state: task.state };
				},
			},
		});

		this.scheduler
			.register(this.generationTaskDef)
			.register(this.toolTaskDef)
			.register(this.turnTaskDef);
	}

	/** 从指定 `Storage` 打开 `Harness` 并自动恢复未终结任务。 */
	static async open(
		storage: Storage,
		options: HarnessOpenOptions,
		ctx: ChordContext = BACKGROUND_CONTEXT,
	): Promise<Harness> {
		const session = await Session.open(storage, ctx);
		const harness = new Harness(session, options);
		await harness.scheduler.resume(ctx);
		return harness;
	}

	/** 获取或创建根对话句柄。 */
	async root(
		options: RootConversationOptions,
		ctx: ChordContext = BACKGROUND_CONTEXT,
	): Promise<HarnessConversation> {
		const id = options.id ?? "root";
		await this.session.commit((tx) => {
			if (!tx.conversation(id)) {
				tx.createConversation({ id });
			}
			tx.setDoc(
				AgentDoc,
				{
					provider: options.agent.model.provider,
					modelId: options.agent.model.modelId,
					systemPrompt: options.agent.systemPrompt ?? "",
				},
				id,
			);
		}, ctx);
		return this.wrapConversation(id);
	}

	/** 订阅指定对话的 `pi.live` 高频内存实时帧（需在 `Harness.open()` 时传入 `live` 选项）。 */
	watchLive(conversationId: ConversationId, listener: LiveListener): () => void {
		if (!this.liveHub) {
			throw new Error("未启用实时流式选项，请在 Harness.open() 中传入 live 配置。");
		}
		return this.liveHub.watch(conversationId, listener);
	}

	/** 关闭调度器与底层持久化存储。 */
	async close(ctx: ChordContext = BACKGROUND_CONTEXT): Promise<void> {
		await this.scheduler.close();
		await this.session.close(ctx);
	}

	private wrapConversation(conversationId: ConversationId): HarnessConversation {
		return {
			id: conversationId,

			submit: async (input: SubmitInput, ctx: ChordContext = BACKGROUND_CONTEXT) => {
				const whenBusy = input.whenBusy ?? "reject";
				const created = await this.session.commit((tx) => {
					const state = tx.doc(SubmissionStateDoc, conversationId);
					const existingId = input.requestId ? state.byRequestId[input.requestId] : undefined;

					const decision = decideSubmissionAdmission(
						conversationId,
						existingId,
						state.activeSubmissionId ?? undefined,
						whenBusy,
					);

					if (decision.kind === "reuse") {
						const record = state.submissions[decision.submissionId];
						if (!record) {
							throw new Error(`提交记录 "${decision.submissionId}" 不存在。`);
						}
						return { record, reused: true, steered: false };
					}

					if (decision.kind === "steer") {
						const active = state.submissions[decision.targetSubmissionId];
						if (!active) {
							throw new Error(`活跃提交 "${decision.targetSubmissionId}" 不存在。`);
						}
						const nextByReq = input.requestId
							? { ...state.byRequestId, [input.requestId]: active.id }
							: state.byRequestId;
						tx.setDoc(
							SubmissionStateDoc,
							{
								...state,
								byRequestId: nextByReq,
								pendingSteers: [...state.pendingSteers, input.content],
							},
							conversationId,
						);
						return { record: active, reused: false, steered: true };
					}

					const submissionId = `sub_${randomUUID().slice(0, 8)}`;

					if (decision.kind === "queue") {
						const placeholder: SubmissionRecord = {
							id: submissionId,
							conversationId,
							taskId: `pending_${submissionId}`,
							status: "running",
						};
						const nextByReq = input.requestId
							? { ...state.byRequestId, [input.requestId]: submissionId }
							: state.byRequestId;
						tx.setDoc(
							SubmissionStateDoc,
							{
								...state,
								byRequestId: nextByReq,
								submissions: { ...state.submissions, [submissionId]: placeholder },
								queuedInputs: [...state.queuedInputs, { submissionId, content: input.content }],
							},
							conversationId,
						);
						return { record: placeholder, reused: false, steered: false };
					}

					// decision.kind === "start"：立即写入 UserEntry 并派生 TurnTask。
					tx.appendEntry(UserEntry, conversationId, { content: input.content });
					const turnTask = tx.spawnTask(
						this.turnTaskDef,
						{ conversationId, submissionId },
						{
							ownership: { kind: "conversation", conversationId },
							conversationId,
						},
					);
					const record: SubmissionRecord = {
						id: submissionId,
						conversationId,
						taskId: turnTask.id,
						status: "running",
					};
					const nextByReq = input.requestId
						? { ...state.byRequestId, [input.requestId]: submissionId }
						: state.byRequestId;
					tx.setDoc(
						SubmissionStateDoc,
						{
							...state,
							activeSubmissionId: submissionId,
							byRequestId: nextByReq,
							submissions: { ...state.submissions, [submissionId]: record },
						},
						conversationId,
					);
					return { record, reused: false, steered: false };
				}, ctx);

				return this.createSubmissionHandle(
					conversationId,
					created.record.id,
					created.record.taskId,
					created.reused,
					created.steered,
				);
			},

			reset: async (handoff: string, ctx: ChordContext = BACKGROUND_CONTEXT) => {
				return await this.session.commit(
					(tx) => tx.appendEntry(ResetEntry, conversationId, { handoff }),
					ctx,
				);
			},

			fork: async (options?: ForkConversationOptions, ctx: ChordContext = BACKGROUND_CONTEXT) => {
				const forked = await this.session.commit(
					(tx) => tx.forkConversation(conversationId, options),
					ctx,
				);
				return this.wrapConversation(forked.id);
			},

			entries: async (ctx: ChordContext = BACKGROUND_CONTEXT) => {
				return await this.session.commit((tx) => tx.entries(conversationId), ctx);
			},

			commit: <T>(fn: (tx: Transaction) => T, ctx: ChordContext = BACKGROUND_CONTEXT) => {
				return this.session.commit(fn, ctx);
			},
		};
	}

	private createSubmissionHandle(
		conversationId: ConversationId,
		submissionId: string,
		initialTaskId: TaskId,
		reused: boolean,
		steered: boolean,
	): SubmissionHandle {
		return {
			id: submissionId,
			taskId: initialTaskId,
			reused,
			steered,

			wait: async (ctx: ChordContext = BACKGROUND_CONTEXT): Promise<SettledSubmission> => {
				while (true) {
					ctx.abortSignal?.throwIfAborted();
					const record = await this.session.commit(
						(tx) => tx.doc(SubmissionStateDoc, conversationId).submissions[submissionId],
						ctx,
					);
					if (!record) {
						throw new Error(`提交 "${submissionId}" 不存在。`);
					}
					if (record.status === "done") {
						return {
							id: submissionId,
							status: "done",
							...(record.answerEntryId !== undefined
								? { answerEntryId: record.answerEntryId }
								: {}),
							...(steered ? { steered: true } : {}),
						};
					}
					if (record.status === "aborted") {
						return { id: submissionId, status: "aborted" };
					}
					if (record.status === "failed") {
						return {
							id: submissionId,
							status: "failed",
							error: record.error ?? "未知错误",
						};
					}
					if (!record.taskId.startsWith("pending_")) {
						await this.scheduler.waitForTask(record.taskId, ctx);
					} else {
						await new Promise((r) => setTimeout(r, 10));
					}
				}
			},

			abort: async (ctx: ChordContext = BACKGROUND_CONTEXT): Promise<void> => {
				const taskId = await this.session.commit((tx) => {
					const state = tx.doc(SubmissionStateDoc, conversationId);
					const record = state.submissions[submissionId];
					if (!record || record.status !== "running") return undefined;

					const updated: SubmissionRecord = { ...record, status: "aborted" };
					const nextActive =
						state.activeSubmissionId === submissionId ? null : state.activeSubmissionId;
					tx.setDoc(
						SubmissionStateDoc,
						{
							...state,
							activeSubmissionId: nextActive,
							submissions: { ...state.submissions, [submissionId]: updated },
						},
						conversationId,
					);
					return record.taskId;
				}, ctx);

				if (taskId && !taskId.startsWith("pending_")) {
					await this.scheduler.cancel(taskId, ctx);
				}
			},
		};
	}

	private async finalizeSubmission(
		runtime: { commit<T>(fn: (tx: Transaction) => T): Promise<T> },
		conversationId: ConversationId,
		submissionId: string,
		status: "done" | "aborted" | "failed",
		answerEntryId?: EntryId,
		error?: string,
	): Promise<void> {
		await runtime.commit((tx) => {
			const state = tx.doc(SubmissionStateDoc, conversationId);
			const existing = state.submissions[submissionId];
			if (!existing) return;

			const updated: SubmissionRecord = {
				...existing,
				status,
				...(answerEntryId !== undefined ? { answerEntryId } : {}),
				...(error !== undefined ? { error } : {}),
			};
			const submissions = { ...state.submissions, [submissionId]: updated };

			// 若排队队列中还有下一条输入，立即原子启动它的 TurnTask。
			let nextActive: string | null = null;
			const remainingQueue = [...state.queuedInputs];
			const nextQueued = remainingQueue.shift();
			if (nextQueued) {
				tx.appendEntry(UserEntry, conversationId, { content: nextQueued.content });
				const nextTurn = tx.spawnTask(
					this.turnTaskDef,
					{ conversationId, submissionId: nextQueued.submissionId },
					{
						ownership: { kind: "conversation", conversationId },
						conversationId,
					},
				);
				submissions[nextQueued.submissionId] = {
					id: nextQueued.submissionId,
					conversationId,
					taskId: nextTurn.id,
					status: "running",
				};
				nextActive = nextQueued.submissionId;
			}

			tx.setDoc(
				SubmissionStateDoc,
				{
					...state,
					activeSubmissionId: nextActive,
					submissions,
					queuedInputs: remainingQueue,
				},
				conversationId,
			);
		});
	}
}
