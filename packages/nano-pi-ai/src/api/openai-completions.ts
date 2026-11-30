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
import { parseSSE } from "../utils/stream-parse.ts";
import { contentText } from "../utils/text.ts";

/** Chat Completions 请求体 `messages` 数组中的单条消息。 */
type ChatCompletionMessage = {
	role: "system" | "user" | "assistant";
	content: string;
};

/**
 * Chat Completions 非流式回复中本适配器关心的最小字段子集。
 * 按“宽进严出”原则，只声明需要读取的字段，忽略上游可能附带的额外字段。
 */
type ChatCompletionResponse = {
	choices?: {
		message?: {
			content?: string | null;
			reasoning_content?: string | null;
			reasoning?: string | null;
		};
		finish_reason?: string | null;
	}[];
};

/** Chat Completions SSE 单个分片中本适配器关心的最小字段子集。 */
type ChatCompletionChunk = {
	choices?: {
		delta?: {
			content?: string | null;
			reasoning_content?: string | null;
			reasoning?: string | null;
		};
		finish_reason?: string | null;
	}[];
};

/** 把库内统一的 `Context` 转换成 Chat Completions 请求体所需的 `messages` 数组。 */
function convertMessages(context: Context): ChatCompletionMessage[] {
	const messages: ChatCompletionMessage[] = [];
	// Chat Completions 把系统提示作为首条 role: "system" 消息放入数组。
	if (context.systemPrompt) {
		messages.push({ role: "system", content: context.systemPrompt });
	}
	for (const message of context.messages) {
		// 通过 message.role 辨别联合收窄：user 直接取文本，assistant 用 contentText 合并内容块，时间戳留在应用层。
		if (message.role === "user") {
			messages.push({ role: "user", content: message.content });
			continue;
		}
		messages.push({
			role: "assistant",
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
 * 与官方 pi-ai 的差异：官方通过 OpenAI SDK 处理兼容选项（compat）、推理字段与工具调用；
 * 这里直接基于标准 `fetch()` 与 `parseSSE()` 手写核心协议转换，便于理解底层 HTTP 交互。
 * @returns 按 `/chat/completions` 协议收发消息的适配器。
 */
export function openAICompletionsApi(): ChatApi {
	return {
		async complete(
			model: Model,
			context: Context,
			options: CompleteOptions,
		): Promise<AssistantMessage> {
			// 1. 校验密钥并向 /chat/completions 发起非流式 POST 请求。
			if (!options.apiKey) {
				throw new Error("Chat Completions 请求需要提供 apiKey。");
			}
			const fetchFn = options.fetch ?? globalThis.fetch;
			const messages = convertMessages(context);
			const baseUrl = model.baseUrl.replace(/\/$/, "");
			const response = await fetchFn(`${baseUrl}/chat/completions`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${options.apiKey}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ model: model.id, messages, stream: false }),
			});

			// 2. 先检查 response.ok：HTTP 429/500 等错误响应可能没有 JSON 正文，先向调用方报告状态码。
			if (!response.ok) {
				throw new Error(`Chat Completions 请求失败（HTTP ${response.status}）。`);
			}

			// 3. 解析 JSON 并做运行时文本校验，确保返回合法的 AssistantMessage。
			const completion: ChatCompletionResponse = await response.json();
			const choice = completion?.choices?.[0];
			const message = choice?.message;
			const text = message?.content;
			if (typeof text !== "string") {
				throw new Error("Chat Completions 的回复中没有文本。");
			}

			// 推理模型可能通过 reasoning_content 或 reasoning 返回思考过程，按出现顺序放在文本之前。
			const content: AssistantMessage["content"] = [];
			const thinking =
				typeof message?.reasoning_content === "string"
					? message.reasoning_content
					: typeof message?.reasoning === "string"
						? message.reasoning
						: undefined;
			if (thinking) {
				content.push({ type: "thinking", thinking });
			}
			content.push({ type: "text", text });

			return {
				role: "assistant",
				content,
				api: model.api,
				provider: model.provider,
				model: model.id,
				stopReason: mapStopReason(choice?.finish_reason),
				timestamp: Date.now(),
			};
		},

		stream(model: Model, context: Context, options: CompleteOptions): AssistantMessageStream {
			const stream = createAssistantMessageEventStream();

			// 同步返回 stream 给调用方，在后台异步发起 stream: true 请求并推送标准事件。
			void (async () => {
				try {
					// 1. 校验密钥并建立 SSE 连接。
					if (!options.apiKey) {
						throw new Error("Chat Completions 请求需要提供 apiKey。");
					}

					const fetchFn = options.fetch ?? globalThis.fetch;
					const baseUrl = model.baseUrl.replace(/\/$/, "");
					const response = await fetchFn(`${baseUrl}/chat/completions`, {
						method: "POST",
						headers: {
							Authorization: `Bearer ${options.apiKey}`,
							"Content-Type": "application/json",
						},
						body: JSON.stringify({
							model: model.id,
							messages: convertMessages(context),
							stream: true,
						}),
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

					// 3. 逐条解析 SSE 分片：依次处理思考增量与正文增量并实时更新 partial。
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
						if (choice?.finish_reason) {
							partial.stopReason = mapStopReason(choice.finish_reason);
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
					// 流式异常不直接抛向未捕获的后台任务，而是收敛成 error 事件通知消费方。
					const errorMessage = createErrorAssistantMessage(model, error);
					stream.push({ type: "error", reason: "error", error: errorMessage });
					stream.end();
				}
			})();

			return stream;
		},
	};
}
