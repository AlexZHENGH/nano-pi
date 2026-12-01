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
	ToolCall,
} from "../types.ts";
import {
	createAssistantMessageEventStream,
	createErrorAssistantMessage,
} from "../utils/event-stream.ts";
import { parseNDJSON } from "../utils/stream-parse.ts";
import { contentText } from "../utils/text.ts";

/** Ollama 原生 `/api/chat` 中的单个工具调用对象（`function.arguments` 直接是 JSON 对象而非字符串）。 */
type OllamaToolCall = {
	id?: string;
	function?: {
		name?: string;
		arguments?: Record<string, unknown>;
	};
};

/** Ollama 原生 `/api/chat` 请求体 `messages` 数组中的单条消息。 */
type OllamaChatMessage =
	| { role: "system"; content: string }
	| { role: "user"; content: string }
	| { role: "assistant"; content: string; tool_calls?: OllamaToolCall[] }
	| { role: "tool"; tool_name: string; content: string };

/**
 * Ollama `/api/chat` NDJSON 单行分片中本适配器关心的最小字段子集。
 * 流式模式下每行附带 `done: false`，最后一行以 `done: true` 和 `done_reason` 标明结束。
 */
type OllamaChatResponse = {
	message?: {
		content?: string | null;
		thinking?: string | null;
		tool_calls?: OllamaToolCall[];
	};
	done?: boolean;
	done_reason?: string | null;
};

/** Ollama 原生 `/api/chat` 请求体 `tools` 数组中的单个函数工具声明。 */
type OllamaTool = {
	type: "function";
	function: {
		name: string;
		description: string;
		parameters: Tool["parameters"];
	};
};

/** 把库内 `Tool[]` 转换成 Ollama `/api/chat` 所需的 `tools` 数组。 */
function convertTools(tools: Tool[]): OllamaTool[] {
	return tools.map((tool) => ({
		type: "function",
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
		},
	}));
}

/** 把库内统一上下文转换成 Ollama `/api/chat` 所需的 `messages` 数组。 */
function convertMessages(context: Context): OllamaChatMessage[] {
	const messages: OllamaChatMessage[] = [];
	if (context.systemPrompt) {
		messages.push({ role: "system", content: context.systemPrompt });
	}
	for (const message of context.messages) {
		if (message.role === "user") {
			messages.push({ role: "user", content: message.content });
			continue;
		}
		if (message.role === "assistant") {
			// Ollama 原生协议中 tool_calls[].function.arguments 直接传对象，无需 JSON.stringify()。
			const text = contentText(message.content);
			const toolCalls = message.content.filter((block) => block.type === "toolCall");
			if (toolCalls.length > 0) {
				messages.push({
					role: "assistant",
					content: text,
					tool_calls: toolCalls.map((call) => ({
						function: {
							name: call.name,
							arguments: call.arguments,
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
		// Ollama 原生协议用 role: "tool" 与 tool_name 回传工具执行结果。
		messages.push({
			role: "tool",
			tool_name: message.toolName,
			content: contentText(message.content),
		});
	}
	return messages;
}

/** 把 Ollama 的 `done_reason` 映射为库内统一的 `StopReason`。 */
function mapStopReason(reason: string | null | undefined): StopReason {
	if (reason === "length") return "length";
	return "stop";
}

/**
 * 创建 Ollama 原生 Chat 协议的适配器。
 * 与官方 pi-ai 对齐：底层只实现流式 `stream()`，非流式调用由 `Models.complete()` 封装在 `stream().result()` 上。
 * 与官方 pi-ai 的差异：官方通常通过 OpenAI 兼容层接入 Ollama；这里专门实现原生的 `/api/chat`，
 * 用来演示免密钥本地服务和 NDJSON 流式解析。
 * @returns 按 `/api/chat` 协议收发流式消息的适配器，本机默认无需 API 密钥。
 */
export function ollamaChatApi(): ChatApi {
	return {
		stream(model: Model, context: Context, options: CompleteOptions): AssistantMessageStream {
			const stream = createAssistantMessageEventStream();

			// 同步返回 stream 给调用方，在后台异步消费 NDJSON 字节流并推送标准事件。
			void (async () => {
				try {
					// 1. 组装免密钥请求头并开启 stream: true 的 NDJSON 连接。
					const fetchFn = options.fetch ?? globalThis.fetch;
					const baseUrl = model.baseUrl.replace(/\/$/, "");
					const headers: Record<string, string> = {
						"Content-Type": "application/json",
					};
					if (options.apiKey) {
						headers.Authorization = `Bearer ${options.apiKey}`;
					}

					const body: Record<string, unknown> = {
						model: model.id,
						messages: convertMessages(context),
						stream: true,
					};
					if (context.tools && context.tools.length > 0) {
						body.tools = convertTools(context.tools);
					}
					const response = await fetchFn(`${baseUrl}/api/chat`, {
						method: "POST",
						headers,
						body: JSON.stringify(body),
						signal: options.signal,
					});

					if (!response.ok) {
						throw new Error(`Ollama Chat 流式请求失败（HTTP ${response.status}）。`);
					}
					if (!response.body) {
						throw new Error("Ollama Chat 响应没有可读的流式正文。");
					}

					// 2. 初始化实时累积消息 partial 并推送 start 事件。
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
					let toolCallCount = 0;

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

					// 3. 逐行解析 NDJSON 分片：依次处理思考增量、正文增量与 tool_calls，遇到 done: true 记录停止原因。
					for await (const raw of parseNDJSON(response.body)) {
						const chunk = raw as OllamaChatResponse;
						const thinkingDelta = chunk.message?.thinking;
						if (typeof thinkingDelta === "string" && thinkingDelta.length > 0) {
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
						const delta = chunk.message?.content;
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
						// 注意 Ollama 原生 /api/chat 的三处协议差异：
						// 1. function.arguments 直接是 JSON 对象（无需 JSON.parse）；
						// 2. call.id 可能缺失，缺失时用 `ollama_call_${index}` 兜底；
						// 3. done_reason 通常仍为 "stop"，若本轮收到工具调用需把 partial.stopReason 设为 "toolUse"。
						if (chunk.message?.tool_calls && chunk.message.tool_calls.length > 0) {
							if (textBlock && !textClosed) {
								textClosed = true;
								stream.push({
									type: "text_end",
									contentIndex: textIndex,
									content: textBlock.text,
									partial,
								});
							}
							for (const call of chunk.message.tool_calls) {
								if (!call.function?.name) {
									throw new Error("Ollama Chat 返回了缺少名称的工具调用。");
								}
								const args = call.function.arguments ?? {};
								if (typeof args !== "object" || args === null || Array.isArray(args)) {
									throw new Error(`工具 "${call.function.name}" 的参数必须是 JSON 对象。`);
								}
								const block: ToolCall = {
									type: "toolCall",
									id: call.id || `ollama_call_${toolCallCount}`,
									name: call.function.name,
									arguments: args,
								};
								toolCallCount += 1;
								const contentIndex = partial.content.length;
								partial.content.push(block);
								stream.push({ type: "toolcall_start", contentIndex, partial });
								stream.push({
									type: "toolcall_delta",
									contentIndex,
									delta: JSON.stringify(args),
									partial,
								});
								stream.push({
									type: "toolcall_end",
									contentIndex,
									toolCall: block,
									partial,
								});
							}
						}
						if (chunk.done) {
							partial.stopReason = toolCallCount > 0 ? "toolUse" : mapStopReason(chunk.done_reason);
						}
					}

					// 4. 所有分片消费完毕后关闭思考块与文本块，推送 done 事件并结束流。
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

					const reason =
						partial.stopReason === "error" || partial.stopReason === "aborted"
							? "stop"
							: partial.stopReason;
					stream.push({ type: "done", reason, message: partial });
					stream.end();
				} catch (error) {
					// 异常收敛为 error 事件，确保流和 result() 都能正常收尾。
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
