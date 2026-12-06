import {
	type AssistantMessage,
	type ChatApi,
	type Context,
	createAssistantMessageEventStream,
	createErrorAssistantMessage,
	createModels,
	createProvider,
	type Model,
	type Models,
} from "nano-pi-ai";
import {
	type CompactionReason,
	CompactionTask,
	type CompactionTaskOutput,
	createRegistry,
	defineExtension,
	Harness,
	hook,
	MemoryStorage,
} from "nano-pi-durable";
import { resolveDurableModels } from "../shared/models.ts";

/** 单轮压缩演示的上下文观测快照。 */
export type NanoCompactionTurnSnapshot = {
	readonly label: string;
	readonly contextMessages: number;
	readonly storedEntries: number;
	readonly headReason?: CompactionReason;
	readonly summaryPreview?: string;
};

/** 15.7 持久化上下文压缩端到端演示结果。 */
export type NanoCompactionDemoResult = {
	readonly mode: "scripted" | "live";
	readonly turns: readonly NanoCompactionTurnSnapshot[];
	readonly backgroundCompacted: boolean;
	readonly manualOutput: CompactionTaskOutput;
	readonly overflowAnswerStatus?: string;
	readonly overflowHeadReason?: CompactionReason;
	readonly finalContextMessages: number;
	readonly finalStoredEntries: number;
};

/** 构造支持模拟摘要、正常流式回复与上下文溢出报错的离线模型运行时。 */
export function createCompactionTestModels(options: {
	readonly onCall: (
		context: Context,
		callIndex: number,
	) =>
		| Promise<{ readonly text?: string; readonly error?: string }>
		| {
				readonly text?: string;
				readonly error?: string;
		  };
}): {
	readonly models: Models;
	readonly modelRef: { readonly provider: string; readonly modelId: string };
} {
	let callIndex = 0;
	const testModel: Model<"openai-completions"> = {
		id: "tiny-3k",
		api: "openai-completions",
		provider: "scripted",
		baseUrl: "http://scripted.local",
	};

	const api: ChatApi = {
		stream(model, context, streamOptions) {
			const eventStream = createAssistantMessageEventStream();
			const index = callIndex;
			callIndex += 1;

			void (async () => {
				try {
					streamOptions?.signal?.throwIfAborted();
					const response = await options.onCall(context, index);
					if (response.error) {
						const errMsg = createErrorAssistantMessage(
							model,
							new Error(response.error),
							"error",
						);
						eventStream.push({ type: "error", reason: "error", error: errMsg });
						eventStream.end();
						return;
					}

					const text = response.text ?? "";
					const message: AssistantMessage = {
						role: "assistant",
						content: text ? [{ type: "text", text }] : [],
						api: model.api,
						provider: model.provider,
						model: model.id,
						stopReason: "stop",
						timestamp: Date.now(),
					};
					eventStream.push({
						type: "start",
						partial: { ...message, content: [] },
					});
					if (text) {
						eventStream.push({
							type: "text_start",
							contentIndex: 0,
							partial: message,
						});
						eventStream.push({
							type: "text_delta",
							contentIndex: 0,
							delta: text,
							partial: message,
						});
						eventStream.push({
							type: "text_end",
							contentIndex: 0,
							content: text,
							partial: message,
						});
					}
					eventStream.push({ type: "done", reason: "stop", message });
					eventStream.end();
				} catch (error) {
					const reason = streamOptions?.signal?.aborted ? "aborted" : "error";
					const errMsg = createErrorAssistantMessage(model, error, reason);
					eventStream.push({ type: "error", reason, error: errMsg });
					eventStream.end();
				}
			})();

			return eventStream;
		},
	};

	const models = createModels();
	models.setProvider(
		createProvider({
			id: testModel.provider,
			models: [testModel],
			api,
			auth: {
				apiKey: {
					name: "SCRIPTED_COMPACTION_LOCAL",
					resolve: async () => ({ auth: {} }),
				},
			},
		}),
	);

	return {
		models,
		modelRef: { provider: testModel.provider, modelId: testModel.id },
	};
}

/**
 * 演示 `nano-pi-durable` 的持久化上下文压缩完整链路：
 *
 * 1. 后台水位线自动触发非阻塞 `CompactionTask`；
 * 2. 手动调用 `root.compact("...")` 生成带指导语的摘要；
 * 3. 模型返回 `prompt is too long` 时自动拉起 `overflow` 压缩并重试完成回答。
 */
export async function runNanoCompactionDemo(
	options: { readonly live?: boolean } = {},
): Promise<NanoCompactionDemoResult> {
	// 真实模型模式：用 .env 中的 OpenAI 兼容端点执行两轮短对话 + 手动 compact()。
	if (options.live) {
		const { models, modelRef } = resolveDurableModels([], { live: true });
		const harness = await Harness.open(new MemoryStorage(), {
			models,
			compaction: {
				enabled: true,
				contextWindow: 128_000,
				reserveTokens: 16_384,
				keepRecentTokens: 80,
				backgroundTokens: 0,
			},
		});
		try {
			const root = await harness.root({
				agent: {
					model: modelRef,
					systemPrompt: "请用简短中文回复，每次不超过两句话。",
				},
			});
			const turns: NanoCompactionTurnSnapshot[] = [];
			for (const question of [
				"请列出架构评审时要关注的三个维度。",
				"再补充一条容错方面的检查项。",
			]) {
				const sub = await root.submit({ type: "input", content: question });
				await sub.wait();
				const ctx = await root.context();
				const all = await root.entries();
				turns.push({
					label: `提问“${question}”后`,
					contextMessages: ctx.messages.length,
					storedEntries: all.length,
					...(ctx.head ? { headReason: ctx.head.data.reason } : {}),
				});
			}

			const taskId = await root.compact("保留全部架构评审维度与容错检查项");
			const taskRecord = await harness.waitForTask(taskId);
			const manualOutput = (taskRecord.output ?? {
				status: "skipped",
				reason: "manual",
				summarizedCount: 0,
			}) as CompactionTaskOutput;
			const finalCtx = await root.context();
			const finalEntries = await root.entries();
			turns.push({
				label: "手动 compact() 后",
				contextMessages: finalCtx.messages.length,
				storedEntries: finalEntries.length,
				...(finalCtx.head
					? {
							headReason: finalCtx.head.data.reason,
							summaryPreview: finalCtx.head.data.summary.slice(0, 80),
						}
					: {}),
			});

			return {
				mode: "live",
				turns,
				backgroundCompacted: false,
				manualOutput,
				finalContextMessages: finalCtx.messages.length,
				finalStoredEntries: finalEntries.length,
			};
		} finally {
			await harness.close();
		}
	}

	// 离线确定性模式：3000 token 窗口，依次验证后台压缩、手动压缩与上下文溢出自动重试。
	let summaryCount = 0;
	let overflowOnce = false;
	const { models, modelRef } = createCompactionTestModels({
		onCall: (context) => {
			if (context.systemPrompt?.includes("summarization")) {
				summaryCount += 1;
				return {
					text: `## 上下文摘要 #${summaryCount}\n已归纳前序架构讨论与核心结论。`,
				};
			}
			if (overflowOnce) {
				overflowOnce = false;
				return { error: "prompt is too long" };
			}
			const lastUser = [...context.messages]
				.reverse()
				.find((m) => m.role === "user");
			const question =
				typeof lastUser?.content === "string" ? lastUser.content : "问题";
			return {
				text: `针对“${question}”的详尽分析：${"持久提交线与状态机设计要点 ".repeat(150)}`,
			};
		},
	});

	let backgroundTokens = 900;
	const harness = await Harness.open(new MemoryStorage(), {
		models,
		compaction: {
			enabled: true,
			contextWindow: 3000,
			reserveTokens: 1000,
			keepRecentTokens: 450,
			get backgroundTokens() {
				return backgroundTokens;
			},
		},
	});

	try {
		const root = await harness.root({ agent: { model: modelRef } });
		const turns: NanoCompactionTurnSnapshot[] = [];

		for (const question of [
			"如何设计单调提交线？",
			"任务状态机如何处理等待与恢复？",
			"工具守卫链如何与沙箱协作？",
		]) {
			const sub = await root.submit({ type: "input", content: question });
			await sub.wait();

			// 等待本轮可能触发的后台压缩任务自然落盘，再采集视角快照。
			const bgTasks = await root.commit((tx) =>
				tx
					.tasks()
					.filter(
						(t) => t.conversationId === root.id && t.kind === "pi.compaction",
					),
			);
			for (const bg of bgTasks) {
				await harness.waitForTask(bg.id);
			}

			const ctx = await root.context();
			const all = await root.entries();
			turns.push({
				label: `提问“${question}”后`,
				contextMessages: ctx.messages.length,
				storedEntries: all.length,
				...(ctx.head
					? {
							headReason: ctx.head.data.reason,
							summaryPreview: ctx.head.data.summary.slice(0, 80),
						}
					: {}),
			});
		}

		const backgroundCompacted = turns.some(
			(t) => t.headReason === "background" || t.headReason === "threshold",
		);

		// 手动触发一次压缩。
		const manualTaskId = await root.compact("重点保留单调提交线与状态机约定");
		const manualRecord = await harness.waitForTask(manualTaskId);
		const manualOutput = (manualRecord.output ?? {
			status: "skipped",
			reason: "manual",
			summarizedCount: 0,
		}) as CompactionTaskOutput;
		const afterManualCtx = await root.context();
		const afterManualEntries = await root.entries();
		turns.push({
			label: "手动 compact() 后",
			contextMessages: afterManualCtx.messages.length,
			storedEntries: afterManualEntries.length,
			...(afterManualCtx.head
				? {
						headReason: afterManualCtx.head.data.reason,
						summaryPreview: afterManualCtx.head.data.summary.slice(0, 80),
					}
				: {}),
		});

		// 关闭后台压缩后再积累一轮对话并模拟上下文溢出，确保下面的压缩纯粹由 overflow 触发。
		backgroundTokens = 0;
		const preOverflow = await root.submit({
			type: "input",
			content: "再补充一下 SQLite 持久化与遥测的注意事项",
		});
		await preOverflow.wait();

		overflowOnce = true;
		const overflowSub = await root.submit({
			type: "input",
			content: "最后总结一下核心不变量",
		});
		const overflowSettled = await overflowSub.wait();
		const finalCtx = await root.context();
		const finalEntries = await root.entries();
		turns.push({
			label: "上下文溢出自动恢复后",
			contextMessages: finalCtx.messages.length,
			storedEntries: finalEntries.length,
			...(finalCtx.head
				? {
						headReason: finalCtx.head.data.reason,
						summaryPreview: finalCtx.head.data.summary.slice(0, 80),
					}
				: {}),
		});

		return {
			mode: "scripted",
			turns,
			backgroundCompacted,
			manualOutput,
			overflowAnswerStatus: overflowSettled.status,
			overflowHeadReason: finalCtx.head?.data.reason,
			finalContextMessages: finalCtx.messages.length,
			finalStoredEntries: finalEntries.length,
		};
	} finally {
		await harness.close();
	}
}

/** 构造一个带 `beforeCompact` 钩子的示例扩展，用于在测试中验证自定义摘要接管。 */
export function createCustomSummaryExtension(customSummary: string) {
	return defineExtension({
		name: "custom-compaction",
		hooks: [
			hook(CompactionTask, {
				beforeCompact: () => ({ kind: "summary", summary: customSummary }),
			}),
		],
	});
}

export { createRegistry };
