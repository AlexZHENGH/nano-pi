import type {
	AssistantMessage,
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

/** Responses API 请求体 `input` 数组中的单条对话消息。 */
type ResponsesInputMessage = {
	role: "user" | "assistant";
	content: string;
};

/**
 * Responses API 非流式回复（或流式终结事件内嵌 `response`）中本适配器关心的最小字段子集。
 * 按“宽进严出”原则，其余无关字段不在此声明，避免上游新增字段时破坏兼容。
 */
type ResponsesBody = {
	status?: string | null;
	incomplete_details?: { reason?: string | null } | null;
	output?: {
		type?: string;
		summary?: { type?: string; text?: string | null }[];
		content?: { type?: string; text?: string | null }[];
	}[];
};

/** Responses API SSE 事件 JSON 中本适配器关心的最小字段子集。 */
type ResponsesStreamEvent = {
	type?: string;
	delta?: string;
	response?: ResponsesBody;
};

/** 把库内统一消息转换成 Responses API 的 `input` 数组（系统提示单独放 `instructions`，不放这里）。 */
function convertInput(context: Context): ResponsesInputMessage[] {
	const input: ResponsesInputMessage[] = [];
	for (const message of context.messages) {
		// 通过 message.role 辨别联合收窄：user 直接取文本，assistant 用 contentText 合并内容块。
		if (message.role === "user") {
			input.push({ role: "user", content: message.content });
			continue;
		}
		if (message.role === "assistant") {
			input.push({ role: "assistant", content: contentText(message.content) });
		}
		// 本适配器暂未实现工具结果协议转换，跳过 toolResult 消息。
	}
	return input;
}

/** 从 Responses API 的 `output` 数组中按顺序收集思考摘要与 `output_text` 文本块。 */
function extractContentBlocks(output: ResponsesBody["output"]): AssistantMessage["content"] {
	const blocks: AssistantMessage["content"] = [];
	for (const item of output ?? []) {
		if (item.type === "reasoning") {
			for (const part of item.summary ?? []) {
				if (part.type === "summary_text" && typeof part.text === "string" && part.text.length > 0) {
					blocks.push({ type: "thinking", thinking: part.text });
				}
			}
			continue;
		}
		if (item.type !== "message") continue;
		for (const part of item.content ?? []) {
			if (part.type === "output_text" && typeof part.text === "string") {
				blocks.push({ type: "text", text: part.text });
			}
		}
	}
	return blocks;
}

/** 把 Responses API 的 `status` 与 `incomplete_details.reason` 映射为库内统一的 `StopReason`。 */
function mapStopReason(body: ResponsesBody): StopReason {
	if (body.status === "incomplete" && body.incomplete_details?.reason === "max_output_tokens") {
		return "length";
	}
	return "stop";
}

/** 构造发往 `/responses` 的 JSON 请求体，`stream` 决定是否开启 SSE 流式返回。 */
function buildPayload(model: Model, context: Context, stream: boolean): Record<string, unknown> {
	const payload: Record<string, unknown> = {
		model: model.id,
		input: convertInput(context),
		stream,
	};
	if (context.systemPrompt) {
		payload.instructions = context.systemPrompt;
	}
	return payload;
}

/**
 * 创建兼容 OpenAI Responses 协议的适配器。
 * 与官方 pi-ai 的差异：官方通过 OpenAI SDK 处理流式、工具调用与思考摘要；
 * 这里直接基于标准 `fetch()` 与 `parseSSE()` 手写核心协议转换，便于看清底层 HTTP 细节。
 * @returns 按 `/responses` 协议收发消息的适配器。
 */
export function openAIResponsesApi(): ChatApi {
	return {
		async complete(
			model: Model,
			context: Context,
			options: CompleteOptions,
		): Promise<AssistantMessage> {
			// 1. 校验密钥并向 /responses 发起非流式 POST 请求。
			if (!options.apiKey) {
				throw new Error("OpenAI Responses 请求需要提供 apiKey。");
			}

			const fetchFn = options.fetch ?? globalThis.fetch;
			const baseUrl = model.baseUrl.replace(/\/$/, "");
			const response = await fetchFn(`${baseUrl}/responses`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${options.apiKey}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(buildPayload(model, context, false)),
			});

			// 2. 先检查 response.ok：错误响应可能没有 JSON 正文，先向调用方报告状态码。
			if (!response.ok) {
				throw new Error(`OpenAI Responses 请求失败（HTTP ${response.status}）。`);
			}

			// 3. 解析 JSON 并提取所有文本块，至少要有 1 个文本块才视为成功。
			const body: ResponsesBody = await response.json();
			const content = extractContentBlocks(body.output);
			if (content.length === 0) {
				throw new Error("OpenAI Responses 的回复中没有文本。");
			}

			return {
				role: "assistant",
				content,
				api: model.api,
				provider: model.provider,
				model: model.id,
				stopReason: mapStopReason(body),
				timestamp: Date.now(),
			};
		},

		stream(model: Model, context: Context, options: CompleteOptions) {
			const stream = createAssistantMessageEventStream();

			// 同步返回 stream 给调用方，在后台异步发起 HTTP 请求并逐条推送标准事件。
			void (async () => {
				try {
					// 1. 校验密钥并开启 stream: true 的 SSE 请求。
					if (!options.apiKey) {
						throw new Error("OpenAI Responses 请求需要提供 apiKey。");
					}

					const fetchFn = options.fetch ?? globalThis.fetch;
					const baseUrl = model.baseUrl.replace(/\/$/, "");
					const response = await fetchFn(`${baseUrl}/responses`, {
						method: "POST",
						headers: {
							Authorization: `Bearer ${options.apiKey}`,
							"Content-Type": "application/json",
						},
						body: JSON.stringify(buildPayload(model, context, true)),
					});

					if (!response.ok) {
						throw new Error(`OpenAI Responses 流式请求失败（HTTP ${response.status}）。`);
					}
					if (!response.body) {
						throw new Error("OpenAI Responses 响应没有可读的流式正文。");
					}

					// 2. 初始化流式累积消息 partial，先推送 start 事件通知消费方流已建立。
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

					// 3. 逐条消费 SSE 载荷：按思考摘要与正文文本的出现顺序推送 start / delta / end 事件。
					for await (const data of parseSSE(response.body)) {
						const event = JSON.parse(data) as ResponsesStreamEvent;
						if (
							event.type === "response.reasoning_summary_text.delta" &&
							typeof event.delta === "string" &&
							event.delta.length > 0
						) {
							if (thinkingIndex === undefined) {
								thinkingIndex = partial.content.length;
								thinkingOpen = true;
								partial.content.push({ type: "thinking", thinking: "" });
								stream.push({ type: "thinking_start", contentIndex: thinkingIndex, partial });
							}
							fullThinking += event.delta;
							partial.content[thinkingIndex] = { type: "thinking", thinking: fullThinking };
							stream.push({
								type: "thinking_delta",
								contentIndex: thinkingIndex,
								delta: event.delta,
								partial,
							});
						} else if (
							event.type === "response.output_text.delta" &&
							typeof event.delta === "string" &&
							event.delta.length > 0
						) {
							closeThinking();
							if (textIndex === undefined) {
								textIndex = partial.content.length;
								partial.content.push({ type: "text", text: "" });
								stream.push({ type: "text_start", contentIndex: textIndex, partial });
							}
							fullText += event.delta;
							partial.content[textIndex] = { type: "text", text: fullText };
							stream.push({
								type: "text_delta",
								contentIndex: textIndex,
								delta: event.delta,
								partial,
							});
						} else if (
							(event.type === "response.completed" || event.type === "response.incomplete") &&
							event.response
						) {
							partial.stopReason = mapStopReason(event.response);
						}
					}

					// 4. 收到全部事件后关闭尚未结束的思考块与文本块，再推送 done 事件并结束流。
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
					// 任何异常都收敛为 error 事件，确保调用方的 for await 与 stream.result() 都能正常收尾。
					const errorMessage = createErrorAssistantMessage(model, error);
					stream.push({ type: "error", reason: "error", error: errorMessage });
					stream.end();
				}
			})();

			return stream;
		},
	};
}
