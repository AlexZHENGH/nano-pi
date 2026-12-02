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
 * 创建面向 `agentLoop()` 的事件流实例，直接复用 `nano-pi-ai` 的通用 `EventStream<T, R>`。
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
 *
 * @param prompts 本次运行追加的起始消息列表（通常是一条用户消息）。
 * @param context 调用前的会话上下文快照（系统提示词、历史消息与工具列表）。
 * @param config 模型定义以及 `transformContext` / `convertToLlm` 转换管线。
 * @param signal 可选取消信号（无取消需求时传 `undefined`），透传给 `transformContext`、`streamFn` 与工具执行。
 * @param streamFn 底层模型流式请求函数（例如 `models.streamSimple.bind(models)` 或测试桩）。
 */
export function agentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	const stream = createAgentEventStream();

	// 同步返回事件流让调用方立刻开始订阅，底层直接复用 runAgentLoop() 并把每条事件推入流中。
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
 * 传入作用域受限的 `onUpdate` 回调运行 `execute()`，并将所有查找/校验/执行异常收敛为 `isError: true` 结果。
 */
async function executeSingleToolCall(
	// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组因函数参数逆变需要 any，与官方 pi-agent-core 一致
	tools: AgentTool<any>[],
	toolCall: ToolCall,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
): Promise<ToolExecutionOutcome> {
	// 1. 按 toolCall.name 查找目标工具并用 validateToolCall(tools, toolCall) 校验参数；
	//    若工具不存在或参数不合法，在 catch 中统一转为 isError: true 的 AgentToolResult。
	// 2. 构造带活跃标记（active = true）的 onUpdate 回调：仅在 execute() 尚未结束时转发 tool_execution_update 事件；
	//    在 finally 中把 active 置为 false，防止工具结束后继续推送脏进度。
	// 3. 调用 tool.execute(toolCall.id, validatedArgs, signal, onUpdate)，返回 { result, isError: Boolean(result.isError) }；
	//    若抛异常则捕获并返回 { result: { content: [{ type: "text", text: message }], details: {} }, isError: true }。
	try {
		const tool = tools.find((item) => item.name === toolCall.name);
		if (!tool) {
			throw new Error(`未找到名为 "${toolCall.name}" 的工具。`);
		}
		const validatedArgs = validateToolCall(tools, toolCall);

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
			const result = await tool.execute(toolCall.id, validatedArgs, signal, onUpdate);
			return { result, isError: Boolean(result.isError) };
		} finally {
			active = false;
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			result: {
				content: [{ type: "text", text: message }],
				details: {},
			},
			isError: true,
		};
	}
}

/**
 * 执行无状态模型循环，并通过可 `await` 的 `emit` 回调按生命周期顺序输出事件，最终返回本次运行产生的新消息列表。
 * 支持多 Turn 工具调用：每轮若助手消息包含 `toolCall` 块，则顺序执行所有工具、写入 `toolResult`、
 * 发出本轮 `turn_end` 后开启下一轮 `turn_start` 继续请求模型，直至不再产生工具调用或遇到错误/取消。
 */
export async function runAgentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	// 1. 复制上下文快照并初始化 newMessages；发出 agent_start、首个 turn_start 以及起始 prompts 的消息事件。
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

	// 2. 多 Turn 循环：
	//    - 首轮已发出 turn_start，后续轮次在发起模型请求前先发出新的 turn_start；
	//    - 调用 streamAssistantResponse() 获取本轮助手消息；
	//    - 若 stopReason 为 "error" 或 "aborted"，直接发出 turn_end(toolResults: []) 与 agent_end 并返回；
	//    - 从 finalMessage.content 提取所有 type === "toolCall" 的块：
	//      * 若非空：依次发出 tool_execution_start → 调用 executeSingleToolCall() → 发出 tool_execution_end →
	//        构造带 details 的 ToolResultMessage 写入 currentContext.messages 与 newMessages，
	//        并发出该 toolResult 的 message_start / message_end；全部完成后发出带 toolResults 的 turn_end，继续下一轮；
	//      * 若为空：发出 turn_end(toolResults: []) 并跳出循环。
	let firstTurn = true;
	const tools = currentContext.tools ?? [];

	while (true) {
		if (!firstTurn) {
			await emit({ type: "turn_start" });
		} else {
			firstTurn = false;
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
		const toolResults: ToolResultMessage[] = [];

		if (toolCalls.length > 0) {
			for (const toolCall of toolCalls) {
				await emit({
					type: "tool_execution_start",
					toolCallId: toolCall.id,
					toolName: toolCall.name,
					args: toolCall.arguments,
				});

				const outcome = await executeSingleToolCall(tools, toolCall, emit, signal);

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

			await emit({ type: "turn_end", message: finalMessage, toolResults });
			continue;
		}

		await emit({ type: "turn_end", message: finalMessage, toolResults: [] });
		break;
	}

	// 3. 所有 Turn 结束后发出唯一的 agent_end 并返回本次新增消息列表。
	await emit({ type: "agent_end", messages: newMessages });
	return newMessages;
}
