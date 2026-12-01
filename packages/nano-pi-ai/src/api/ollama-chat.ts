import type {
	AssistantMessage,
	AssistantMessageStream,
	ChatApi,
	CompleteOptions,
	Context,
	Model,
	StopReason,
} from "../types.ts";
import {
	createAssistantMessageEventStream,
	createErrorAssistantMessage,
} from "../utils/event-stream.ts";
import { parseNDJSON } from "../utils/stream-parse.ts";
import { contentText } from "../utils/text.ts";

/** Ollama 原生 `/api/chat` 请求体 `messages` 数组中的单条消息。 */
type OllamaChatMessage = {
	role: "system" | "user" | "assistant";
	content: string;
};

/**
 * Ollama `/api/chat` 非流式回复或 NDJSON 单行分片中本适配器关心的最小字段子集。
 * 流式模式下每行附带 `done: false`，最后一行以 `done: true` 和 `done_reason` 标明结束。
 */
type OllamaChatResponse = {
	message?: { content?: string | null; thinking?: string | null };
	done?: boolean;
	done_reason?: string | null;
};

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
			messages.push({
				role: "assistant",
				content: contentText(message.content),
			});
		}
		// 本适配器暂未实现工具结果协议转换，跳过 toolResult 消息。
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
 * 与官方 pi-ai 的差异：官方通常通过 OpenAI 兼容层接入 Ollama；这里专门实现原生的 `/api/chat`，
 * 用来演示免密钥本地服务和 NDJSON 流式解析。
 * @returns 按 `/api/chat` 协议收发消息的适配器，本机默认无需 API 密钥。
 */
export function ollamaChatApi(): ChatApi {
	return {
		async complete(
			model: Model,
			context: Context,
			options: CompleteOptions,
		): Promise<AssistantMessage> {
			// 1. 组装请求头：本机 Ollama 默认免密钥，仅在显式提供 apiKey 时才附带 Authorization 头。
			const fetchFn = options.fetch ?? globalThis.fetch;
			const baseUrl = model.baseUrl.replace(/\/$/, "");
			const headers: Record<string, string> = {
				"Content-Type": "application/json",
			};
			if (options.apiKey) {
				headers.Authorization = `Bearer ${options.apiKey}`;
			}

			// 2. 发送非流式 POST /api/chat 并检查 HTTP 状态码。
			const response = await fetchFn(`${baseUrl}/api/chat`, {
				method: "POST",
				headers,
				body: JSON.stringify({
					model: model.id,
					messages: convertMessages(context),
					stream: false,
				}),
			});

			if (!response.ok) {
				throw new Error(`Ollama Chat 请求失败（HTTP ${response.status}）。`);
			}

			// 3. 解析顶层 message.content（不经过 choices 数组）并封装成统一 AssistantMessage。
			const body: OllamaChatResponse = await response.json();
			const text = body.message?.content;
			if (typeof text !== "string") {
				throw new Error("Ollama Chat 的回复中没有文本。");
			}

			// 推理模型返回非空 message.thinking 时，先收集为思考内容块。
			const content: AssistantMessage["content"] = [];
			if (typeof body.message?.thinking === "string" && body.message.thinking.length > 0) {
				content.push({ type: "thinking", thinking: body.message.thinking });
			}
			content.push({ type: "text", text });

			return {
				role: "assistant",
				content,
				api: model.api,
				provider: model.provider,
				model: model.id,
				stopReason: mapStopReason(body.done_reason),
				timestamp: Date.now(),
			};
		},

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

					const response = await fetchFn(`${baseUrl}/api/chat`, {
						method: "POST",
						headers,
						body: JSON.stringify({
							model: model.id,
							messages: convertMessages(context),
							stream: true,
						}),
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
					let textIndex: number | undefined;
					let fullText = "";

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

					// 3. 逐行解析 NDJSON 分片：依次处理思考增量与正文增量，遇到 done: true 记录停止原因。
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
							if (textIndex === undefined) {
								textIndex = partial.content.length;
								partial.content.push({ type: "text", text: "" });
								stream.push({ type: "text_start", contentIndex: textIndex, partial });
							}
							fullText += delta;
							partial.content[textIndex] = { type: "text", text: fullText };
							stream.push({
								type: "text_delta",
								contentIndex: textIndex,
								delta,
								partial,
							});
						}
						if (chunk.done) {
							partial.stopReason = mapStopReason(chunk.done_reason);
						}
					}

					// 4. 所有分片消费完毕后关闭思考块与文本块，推送 done 事件并结束流。
					closeThinking();
					if (textIndex !== undefined) {
						stream.push({
							type: "text_end",
							contentIndex: textIndex,
							content: fullText,
							partial,
						});
					}

					const reason = partial.stopReason === "error" ? "stop" : partial.stopReason;
					stream.push({ type: "done", reason, message: partial });
					stream.end();
				} catch (error) {
					// 异常收敛为 error 事件，确保流和 result() 都能正常收尾。
					const errorMessage = createErrorAssistantMessage(model, error);
					stream.push({ type: "error", reason: "error", error: errorMessage });
					stream.end();
				}
			})();

			return stream;
		},
	};
}
