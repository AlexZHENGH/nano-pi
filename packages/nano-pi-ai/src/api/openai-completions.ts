import type {
	AssistantMessage,
	AssistantMessageStream,
	ChatApi,
	CompleteOptions,
	Context,
	Model,
	StopReason,
	TextContent,
	Tool,
	// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
	ToolCall,
} from "../types.ts";
import {
	createAssistantMessageEventStream,
	createErrorAssistantMessage,
} from "../utils/event-stream.ts";
import { parseSSE } from "../utils/stream-parse.ts";
import { contentText } from "../utils/text.ts";

/** Chat Completions 协议中的单个工具调用对象（`arguments` 在协议层是 JSON 字符串）。 */
type ChatCompletionToolCall = {
	id: string;
	type: "function";
	function: {
		name: string;
		arguments: string;
	};
};

/** Chat Completions 请求体 `messages` 数组中的单条消息。 */
type ChatCompletionMessage =
	| { role: "system"; content: string }
	| { role: "user"; content: string }
	| {
			role: "assistant";
			content: string | null;
			tool_calls?: ChatCompletionToolCall[];
	  }
	| { role: "tool"; tool_call_id: string; content: string };

/** Chat Completions SSE 分片中 `delta.tool_calls` 数组的单条增量。 */
type ChatCompletionToolCallDelta = {
	index?: number;
	id?: string;
	type?: string;
	function?: {
		name?: string;
		arguments?: string;
	};
};

/** Chat Completions SSE 单个分片中本适配器关心的最小字段子集。 */
type ChatCompletionChunk = {
	choices?: {
		delta?: {
			content?: string | null;
			reasoning_content?: string | null;
			reasoning?: string | null;
			tool_calls?: ChatCompletionToolCallDelta[];
		};
		finish_reason?: string | null;
	}[];
};

/** Chat Completions 请求体 `tools` 数组中的单个函数工具声明。 */
type ChatCompletionTool = {
	type: "function";
	function: {
		name: string;
		description: string;
		parameters: Tool["parameters"];
	};
};

/** 把库内 `Tool[]` 转换成 Chat Completions 请求体所需的 `tools` 数组。 */
// biome-ignore lint/correctness/noUnusedVariables: 完成 TODO 后删除这一行
function convertTools(tools: Tool[]): ChatCompletionTool[] {
	return tools.map((tool) => ({
		type: "function",
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
		},
	}));
}

/** 把库内统一的 `Context` 转换成 Chat Completions 请求体所需的 `messages` 数组。 */
function convertMessages(context: Context): ChatCompletionMessage[] {
	const messages: ChatCompletionMessage[] = [];
	// Chat Completions 把系统提示作为首条 role: "system" 消息放入数组。
	if (context.systemPrompt) {
		messages.push({ role: "system", content: context.systemPrompt });
	}
	for (const message of context.messages) {
		// 通过 message.role 辨别联合收窄：user 直接取文本，assistant 需同时处理文本和工具调用，toolResult 转成 role: "tool"。
		if (message.role === "user") {
			messages.push({ role: "user", content: message.content });
			continue;
		}
		if (message.role === "assistant") {
			// 如果助手消息里包含 ToolCall 块，需要附带 tool_calls 数组（其中 function.arguments 序列化为 JSON 字符串），
			// 且没有文本时把 content 设为 null。
			const text = contentText(message.content);
			const toolCalls = message.content.filter((block) => block.type === "toolCall");
			if (toolCalls.length > 0) {
				messages.push({
					role: "assistant",
					content: text || null,
					tool_calls: toolCalls.map((call) => ({
						id: call.id,
						type: "function",
						function: {
							name: call.name,
							arguments: JSON.stringify(call.arguments),
						},
					})),
				});
			} else {
				messages.push({
					role: "assistant",
					content: text,
				});
			}
			continue;
		}
		// Chat Completions 用 role: "tool" 与 tool_call_id 把工具执行结果回传给模型。
		messages.push({
			role: "tool",
			tool_call_id: message.toolCallId,
			content: contentText(message.content),
		});
	}
	return messages;
}

/** 把服务端返回的 `finish_reason` 映射为库内统一的 `StopReason`。 */
function mapStopReason(reason: string | null | undefined): StopReason {
	switch (reason) {
		case "length":
			return "length";
		case "tool_calls":
			return "toolUse";
		default:
			return "stop";
	}
}

/**
 * 创建兼容 OpenAI Chat Completions 协议的适配器。
 * 与官方 pi-ai 对齐：底层只维护一套流式 `stream()` 实现，非流式调用由 `Models.complete()` 封装在 `stream().result()` 上。
 * 与官方 pi-ai 的差异：官方通过 OpenAI SDK 处理兼容选项（compat）与推理字段；
 * 这里直接基于标准 `fetch()` 与 `parseSSE()` 手写核心协议转换，便于理解底层 HTTP 交互。
 * @returns 按 `/chat/completions` 协议收发流式消息的适配器。
 */
export function openAICompletionsApi(): ChatApi {
	return {
		stream(model: Model, context: Context, options: CompleteOptions): AssistantMessageStream {
			const stream = createAssistantMessageEventStream();

			// 同步返回 stream 给调用方，在后台异步发起 stream: true 请求并推送标准事件。
			void (async () => {
				try {
					// 1. 校验密钥并建立 SSE 连接；若 context.tools 非空，还要在请求体里附带转换后的 tools。
					if (!options.apiKey) {
						throw new Error("Chat Completions 请求需要提供 apiKey。");
					}

					const fetchFn = options.fetch ?? globalThis.fetch;
					const baseUrl = model.baseUrl.replace(/\/$/, "");
					// TODO: 当 context.tools 非空时，把 convertTools(context.tools) 放进请求体 body.tools
					const body: Record<string, unknown> = {
						model: model.id,
						messages: convertMessages(context),
						stream: true,
					};
					const response = await fetchFn(`${baseUrl}/chat/completions`, {
						method: "POST",
						headers: {
							Authorization: `Bearer ${options.apiKey}`,
							"Content-Type": "application/json",
						},
						body: JSON.stringify(body),
						signal: options.signal,
					});

					if (!response.ok) {
						throw new Error(`Chat Completions 流式请求失败（HTTP ${response.status}）。`);
					}
					if (!response.body) {
						throw new Error("Chat Completions 响应没有可读的流式正文。");
					}

					// 2. 初始化实时累积的 partial 消息并推送 start 事件。
					const partial: AssistantMessage = {
						role: "assistant",
						content: [],
						api: model.api,
						provider: model.provider,
						model: model.id,
						stopReason: "stop",
						timestamp: Date.now(),
					};
					stream.push({ type: "start", partial });

					let thinkingIndex: number | undefined;
					let thinkingOpen = false;
					let fullThinking = "";
					let textBlock: TextContent | undefined;
					let textIndex = 0;
					let textClosed = false;

					const closeThinking = () => {
						if (thinkingOpen && thinkingIndex !== undefined) {
							thinkingOpen = false;
							stream.push({
								type: "thinking_end",
								contentIndex: thinkingIndex,
								content: fullThinking,
								partial,
							});
						}
					};

					// 3. 逐条解析 SSE 分片：处理思考增量、文本增量（delta.content）和工具调用增量（delta.tool_calls）。
					for await (const data of parseSSE(response.body)) {
						const chunk = JSON.parse(data) as ChatCompletionChunk;
						const choice = chunk.choices?.[0];
						const thinkingDelta =
							typeof choice?.delta?.reasoning_content === "string"
								? choice.delta.reasoning_content
								: typeof choice?.delta?.reasoning === "string"
									? choice.delta.reasoning
									: undefined;
						if (thinkingDelta && thinkingDelta.length > 0) {
							if (thinkingIndex === undefined) {
								thinkingIndex = partial.content.length;
								thinkingOpen = true;
								partial.content.push({ type: "thinking", thinking: "" });
								stream.push({ type: "thinking_start", contentIndex: thinkingIndex, partial });
							}
							fullThinking += thinkingDelta;
							partial.content[thinkingIndex] = { type: "thinking", thinking: fullThinking };
							stream.push({
								type: "thinking_delta",
								contentIndex: thinkingIndex,
								delta: thinkingDelta,
								partial,
							});
						}
						const delta = choice?.delta?.content;
						if (typeof delta === "string" && delta.length > 0) {
							closeThinking();
							if (!textBlock) {
								textBlock = { type: "text", text: "" };
								textIndex = partial.content.length;
								partial.content.push(textBlock);
								stream.push({ type: "text_start", contentIndex: textIndex, partial });
							}
							textBlock.text += delta;
							stream.push({
								type: "text_delta",
								contentIndex: textIndex,
								delta,
								partial,
							});
						}

						// 当分片包含 delta.tool_calls 时：先关闭尚未结束的文本块，再按 call.index 累积 id、name 和 arguments 碎片，
						// 首次见到该 index 时推送 toolcall_start，收到 arguments 碎片时推送 toolcall_delta。
						// TODO: 实现 delta.tool_calls 的按 index 增量累积与 toolcall_start / toolcall_delta 推送

						if (choice?.finish_reason) {
							partial.stopReason = mapStopReason(choice.finish_reason);
						}
					}

					// 4. 所有分片消费完毕后关闭思考块与未结束的文本块；把每个工具调用累积的 arguments JSON 解析成对象并推送 toolcall_end。
					closeThinking();
					if (textBlock && !textClosed) {
						textClosed = true;
						stream.push({
							type: "text_end",
							contentIndex: textIndex,
							content: textBlock.text,
							partial,
						});
					}
					// TODO: 校验每个流式工具调用的 id / name，JSON.parse() 解析参数对象写入 block.arguments，并推送 toolcall_end

					const reason =
						partial.stopReason === "error" || partial.stopReason === "aborted"
							? "stop"
							: partial.stopReason;
					stream.push({ type: "done", reason, message: partial });
					stream.end();
				} catch (error) {
					// 流式异常不直接抛向未捕获的后台任务，而是收敛成 error 事件通知消费方。
					const reason = options.signal?.aborted ? "aborted" : "error";
					const errorMessage = createErrorAssistantMessage(model, error, reason);
					stream.push({ type: "error", reason, error: errorMessage });
					stream.end();
				}
			})();

			return stream;
		},
	};
}
