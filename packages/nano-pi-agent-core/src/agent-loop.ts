import {
	type AssistantMessage,
	type Context,
	createErrorAssistantMessage,
	EventStream,
	type Message,
} from "nano-pi-ai";
import type { AgentContext, AgentEvent, AgentLoopConfig, AgentMessage, StreamFn } from "./types.ts";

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
 * @param context 调用前的会话上下文快照（系统提示词与历史消息）。
 * @param config 模型定义以及 `transformContext` / `convertToLlm` 转换管线。
 * @param signal 可选取消信号（无取消需求时传 `undefined`），透传给 `transformContext` 与 `streamFn`。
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
 * 执行无状态模型循环，并通过可 `await` 的 `emit` 回调按生命周期顺序输出事件，最终返回本次运行产生的新消息列表。
 * `agentLoop()`（面向流式迭代）与 `Agent`（直接同步内部状态并通知订阅者）共用这一核心实现，
 * 避免 `Agent` 经过中间队列而导致状态更新滞后于循环进度。
 */
export async function runAgentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	// 1. 复制一份 context.messages 避免修改调用方原数组，准备 newMessages 列表；
	//    依次发出 agent_start、turn_start，并为 prompts 中的每条消息发出 message_start / message_end。
	const currentContext: AgentContext = {
		...context,
		messages: [...context.messages],
	};
	const newMessages: AgentMessage[] = [...prompts];

	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });
	for (const prompt of prompts) {
		await emit({ type: "message_start", message: prompt });
		await emit({ type: "message_end", message: prompt });
		currentContext.messages.push(prompt);
	}

	// 2. 按顺序运行可选的 config.transformContext(messages, signal) 与必需的 config.convertToLlm(messages)，
	//    组装发给底层模型的 Context（包含 systemPrompt 与标准 Message[]）。
	let messages = currentContext.messages;
	if (config.transformContext) {
		messages = await config.transformContext(messages, signal);
	}
	const llmMessages = await config.convertToLlm(messages);
	const llmContext: Context = {
		systemPrompt: currentContext.systemPrompt,
		messages: llmMessages,
	};

	// 3. 调用 streamFn(config.model, llmContext, { signal }) 获取底层流并遍历每条 AssistantMessageEvent：
	//    - start：推送 message_start（event.partial）
	//    - text_* / toolcall_*：推送 message_update（message: event.partial, assistantMessageEvent: event）
	//    - done / error：取出最终消息，写入 currentContext.messages 与 newMessages，推送 message_end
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

	// 4. 依次发出 turn_end（toolResults: []）和 agent_end（messages: newMessages），并返回本次新增消息列表。
	await emit({ type: "turn_end", message: finalMessage, toolResults: [] });
	await emit({ type: "agent_end", messages: newMessages });
	return newMessages;
}
