import {
	type AssistantMessage,
	type Context,
	createErrorAssistantMessage,
	EventStream,
	type Message,
	type ToolCall,
	type ToolResultMessage,
	validateToolCall,
} from "nano-pi-ai";
import type {
	AgentContext,
	AgentEvent,
	AgentLoopConfig,
	AgentMessage,
	AgentTool,
	AgentToolResult,
	StreamFn,
} from "./types.ts";

/**
 * 默认的 `AgentMessage[] -> Message[]` 转换函数：只保留 `nano-pi-ai` 认识的三种标准角色消息，
 * 过滤掉应用层自定义的非模型消息（如界面通知）。
 */
export function defaultConvertToLlm(messages: AgentMessage[]): Message[] {
	return messages.filter(
		(message): message is Message =>
			message.role === "user" || message.role === "assistant" || message.role === "toolResult",
	);
}

/**
 * 创建面向 `agentLoop()` / `agentLoopContinue()` 的事件流实例，直接复用 `nano-pi-ai` 的通用 `EventStream<T, R>`。
 * 泛型实参拆解：
 * - 流内单条事件 `T = AgentEvent`；
 * - 流结束时 `stream.result()` 返回的最终结果 `R = AgentMessage[]`（取自终结事件 `agent_end.messages`）。
 */
function createAgentEventStream(): EventStream<AgentEvent, AgentMessage[]> {
	return new EventStream<AgentEvent, AgentMessage[]>(
		(event) => event.type === "agent_end",
		(event) => (event.type === "agent_end" ? event.messages : []),
	);
}

/**
 * 事件循环向消费方投递事件的回调契约。
 * 循环每产出一条事件都会 `await emit(event)`，确保有状态外壳（如 `Agent`）在循环进入下一步前完成状态更新与异步监听回调。
 */
export type AgentEventSink = (event: AgentEvent) => Promise<void> | void;

/**
 * 无状态 Agent 事件循环入口：根据本次追加的 `prompts`、历史上下文 `context` 与配置 `config`，
 * 立即同步返回一个可 `for await...of` 消费的 `EventStream<AgentEvent, AgentMessage[]>`。
 * 不会原地修改外部传入的 `context.messages`，调用方可通过 `await stream.result()` 获取本次运行产生的新消息列表。
 */
export function agentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	const stream = createAgentEventStream();

	void runAgentLoop(
		prompts,
		context,
		config,
		(event) => {
			stream.push(event);
		},
		signal,
		streamFn,
	).then((messages) => {
		stream.end(messages);
	});

	return stream;
}

/**
 * 从已有上下文直接续跑的无状态事件循环入口（不追加新的 `prompts`）。
 * 要求 `context.messages` 非空且队尾消息角色不是 `"assistant"`（通常用于失败重试或恢复未回复会话）。
 */
export function agentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	assertCanContinue(context);

	const stream = createAgentEventStream();

	void runAgentLoopContinue(
		context,
		config,
		(event) => {
			stream.push(event);
		},
		signal,
		streamFn,
	).then((messages) => {
		stream.end(messages);
	});

	return stream;
}

/** 校验续跑前提：`context.messages` 必须非空且队尾不能是 `assistant` 消息。 */
function assertCanContinue(context: AgentContext): void {
	if (context.messages.length === 0) {
		throw new Error("Cannot continue: no messages in context");
	}
	const lastMessage = context.messages[context.messages.length - 1];
	if (lastMessage?.role === "assistant") {
		throw new Error("Cannot continue from message role: assistant");
	}
}

/**
 * 发起单次底层模型流式请求，把 `AssistantMessageEvent` 转发为 `AgentEvent`，
 * 并把最终助手消息写入 `currentContext.messages` 与 `newMessages`。
 */
async function streamAssistantResponse(
	currentContext: AgentContext,
	newMessages: AgentMessage[],
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AssistantMessage> {
	let messages = currentContext.messages;
	if (config.transformContext) {
		messages = await config.transformContext(messages, signal);
	}
	const llmMessages = await config.convertToLlm(messages);
	const llmContext: Context = {
		systemPrompt: currentContext.systemPrompt,
		messages: llmMessages,
		tools: currentContext.tools,
	};

	let finalMessage: AssistantMessage | undefined;
	let addedPartial = false;

	const responseStream = await streamFn(config.model, llmContext, { signal });
	for await (const event of responseStream) {
		switch (event.type) {
			case "start":
				addedPartial = true;
				await emit({ type: "message_start", message: event.partial });
				break;
			case "text_start":
			case "text_delta":
			case "text_end":
			case "toolcall_start":
			case "toolcall_delta":
			case "toolcall_end":
				await emit({
					type: "message_update",
					message: event.partial,
					assistantMessageEvent: event,
				});
				break;
			case "done":
			case "error": {
				finalMessage = event.type === "done" ? event.message : event.error;
				if (!addedPartial) {
					await emit({ type: "message_start", message: finalMessage });
				}
				currentContext.messages.push(finalMessage);
				newMessages.push(finalMessage);
				await emit({ type: "message_end", message: finalMessage });
				break;
			}
		}
	}

	if (!finalMessage) {
		finalMessage = createErrorAssistantMessage(
			config.model,
			new Error("底层事件流未产出 done 或 error 终结事件。"),
			signal?.aborted ? "aborted" : "error",
		);
		currentContext.messages.push(finalMessage);
		newMessages.push(finalMessage);
		await emit({ type: "message_end", message: finalMessage });
	}

	return finalMessage;
}

/** 单次工具调用执行后的标准化结果。 */
type ToolExecutionOutcome = {
	result: AgentToolResult<unknown>;
	isError: boolean;
};

/**
 * 执行单次工具调用：按名称查找工具、用 `validateToolCall()` 校验参数、
 * 依次应用 `beforeToolCall` 拦截、`tool.execute()` 执行（含受限 `onUpdate`）与 `afterToolCall` 覆写，
 * 并将所有查找/校验/执行异常收敛为 `isError: true` 结果。
 */
async function executeSingleToolCall(
	// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组因函数参数逆变需要 any，与官方 pi-agent-core 一致
	tools: AgentTool<any>[],
	assistantMessage: AssistantMessage,
	toolCall: ToolCall,
	currentContext: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
): Promise<ToolExecutionOutcome> {
	let validatedArgs: unknown = toolCall.arguments;
	let result: AgentToolResult<unknown>;
	let isError = false;

	try {
		const tool = tools.find((item) => item.name === toolCall.name);
		if (!tool) {
			throw new Error(`未找到名为 "${toolCall.name}" 的工具。`);
		}
		validatedArgs = validateToolCall(tools, toolCall);

		// 若配置了 config.beforeToolCall，在校验通过后、execute() 之前调用：
		// 当返回值满足 beforeResult?.block === true 时，跳过 execute() 与 afterToolCall，
		// 直接返回 isError: true 且内容为 beforeResult.reason || "Tool execution was blocked" 的结果。
		if (config.beforeToolCall) {
			const beforeResult = await config.beforeToolCall(
				{
					assistantMessage,
					toolCall,
					args: validatedArgs,
					context: currentContext,
				},
				signal,
			);
			if (beforeResult?.block) {
				return {
					result: {
						content: [{ type: "text", text: beforeResult.reason || "Tool execution was blocked" }],
						details: {},
					},
					isError: true,
				};
			}
		}

		let active = true;
		const onUpdate = (partialResult: AgentToolResult<unknown>) => {
			if (!active) return;
			void emit({
				type: "tool_execution_update",
				toolCallId: toolCall.id,
				toolName: toolCall.name,
				args: toolCall.arguments,
				partialResult,
			});
		};

		try {
			result = await tool.execute(toolCall.id, validatedArgs, signal, onUpdate);
			isError = Boolean(result.isError);
		} finally {
			active = false;
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		result = {
			content: [{ type: "text", text: message }],
			details: {},
		};
		isError = true;
	}

	// 若配置了 config.afterToolCall（且未被 beforeToolCall 拦截），在此调用并按字段覆写
	// content、details、isError（未返回的字段保持原值）。
	if (config.afterToolCall) {
		const afterResult = await config.afterToolCall(
			{
				assistantMessage,
				toolCall,
				args: validatedArgs,
				result,
				isError,
				context: currentContext,
			},
			signal,
		);
		if (afterResult) {
			result = {
				content: afterResult.content ?? result.content,
				details: afterResult.details !== undefined ? afterResult.details : result.details,
			};
			isError = afterResult.isError ?? isError;
		}
	}

	return { result, isError };
}

/**
 * 内部共用的双层循环核心：`runAgentLoop()` 与 `runAgentLoopContinue()` 都委托给它执行。
 * - 内层循环处理“消费待发消息 → 模型请求 → 顺序执行工具 → 轮询 steering 队列”；
 * - 外层循环仅在内层无工具调用且 steering 为空时轮询 followUp 队列，有消息则开启新一轮，否则结束。
 */
async function runLoop(
	currentContext: AgentContext,
	newMessages: AgentMessage[],
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	let firstTurn = true;
	const tools = currentContext.tools ?? [];

	// 1. 初始时通过 config.getSteeringMessages?.() 获取可能在启动前排入的 pendingMessages；
	let pendingMessages: AgentMessage[] = (await config.getSteeringMessages?.()) ?? [];

	// 2. 外层 followUp 循环 + 内层（工具 + steering）循环：
	while (true) {
		let hasMoreToolCalls = true;

		while (hasMoreToolCalls || pendingMessages.length > 0) {
			if (!firstTurn) {
				await emit({ type: "turn_start" });
			} else {
				firstTurn = false;
			}

			// 若本轮存在待注入的 steering 或 followUp 消息，先写入历史并发出消息事件。
			if (pendingMessages.length > 0) {
				for (const message of pendingMessages) {
					await emit({ type: "message_start", message });
					await emit({ type: "message_end", message });
					currentContext.messages.push(message);
					newMessages.push(message);
				}
				pendingMessages = [];
			}

			const finalMessage = await streamAssistantResponse(
				currentContext,
				newMessages,
				config,
				emit,
				signal,
				streamFn,
			);

			if (finalMessage.stopReason === "error" || finalMessage.stopReason === "aborted") {
				await emit({ type: "turn_end", message: finalMessage, toolResults: [] });
				await emit({ type: "agent_end", messages: newMessages });
				return newMessages;
			}

			const toolCalls = finalMessage.content.filter(
				(block): block is ToolCall => block.type === "toolCall",
			);
			hasMoreToolCalls = toolCalls.length > 0;
			const toolResults: ToolResultMessage[] = [];

			if (hasMoreToolCalls) {
				for (const toolCall of toolCalls) {
					await emit({
						type: "tool_execution_start",
						toolCallId: toolCall.id,
						toolName: toolCall.name,
						args: toolCall.arguments,
					});

					const outcome = await executeSingleToolCall(
						tools,
						finalMessage,
						toolCall,
						currentContext,
						config,
						emit,
						signal,
					);

					await emit({
						type: "tool_execution_end",
						toolCallId: toolCall.id,
						toolName: toolCall.name,
						result: outcome.result,
						isError: outcome.isError,
					});

					const toolResultMessage: ToolResultMessage = {
						role: "toolResult",
						toolCallId: toolCall.id,
						toolName: toolCall.name,
						content: outcome.result.content,
						details: outcome.result.details,
						isError: outcome.isError,
						timestamp: Date.now(),
					};
					toolResults.push(toolResultMessage);
					currentContext.messages.push(toolResultMessage);
					newMessages.push(toolResultMessage);
					await emit({ type: "message_start", message: toolResultMessage });
					await emit({ type: "message_end", message: toolResultMessage });
				}
			}

			await emit({ type: "turn_end", message: finalMessage, toolResults });

			// 每轮结束后立即轮询 steering 队列（优先级高于 followUp）。
			pendingMessages = (await config.getSteeringMessages?.()) ?? [];
		}

		// 3. 跳出内层后（不再有工具调用且 steering 为空）再轮询 followUp 队列；有消息则继续外层循环。
		const followUpMessages = (await config.getFollowUpMessages?.()) ?? [];
		if (followUpMessages.length > 0) {
			pendingMessages = followUpMessages;
			continue;
		}
		break;
	}

	await emit({ type: "agent_end", messages: newMessages });
	return newMessages;
}

/**
 * 带初始 `prompts` 启动无状态模型循环，并通过可 `await` 的 `emit` 回调输出完整生命周期事件。
 */
export async function runAgentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	const currentContext: AgentContext = {
		...context,
		messages: [...context.messages],
		tools: context.tools ? [...context.tools] : undefined,
	};
	const newMessages: AgentMessage[] = [...prompts];

	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });
	for (const prompt of prompts) {
		await emit({ type: "message_start", message: prompt });
		await emit({ type: "message_end", message: prompt });
		currentContext.messages.push(prompt);
	}

	return runLoop(currentContext, newMessages, config, emit, signal, streamFn);
}

/**
 * 不追加新消息，直接从已有 `context.messages` 续跑无状态模型循环。
 */
export async function runAgentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	assertCanContinue(context);

	const currentContext: AgentContext = {
		...context,
		messages: [...context.messages],
		tools: context.tools ? [...context.tools] : undefined,
	};
	const newMessages: AgentMessage[] = [];

	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });

	return runLoop(currentContext, newMessages, config, emit, signal, streamFn);
}
