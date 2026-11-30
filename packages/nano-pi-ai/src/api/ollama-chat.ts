import type {
	AssistantMessage,
	AssistantMessageStream,
	ChatApi,
	CompleteOptions,
	Context,
	Model,
	StopReason,
} from "../types.ts";
import { contentText } from "../utils/text.ts";

/** Ollama 原生 /api/chat 请求中的消息项。 */
type OllamaChatMessage = {
	role: "system" | "user" | "assistant";
	content: string;
};

/** Ollama /api/chat 非流式回复中本例需要读取的字段。 */
type OllamaChatResponse = {
	message?: { content?: string | null; thinking?: string | null };
	done_reason?: string | null;
};

/** 把库内统一上下文转换成 Ollama /api/chat 所需的 messages 数组。 */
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
		messages.push({
			role: "assistant",
			content: contentText(message.content),
		});
	}
	return messages;
}

/** 把 Ollama 的 done_reason 映射为库内统一的 StopReason。 */
function mapStopReason(reason: string | null | undefined): StopReason {
	if (reason === "length") return "length";
	return "stop";
}

/**
 * 创建 Ollama 原生 Chat 协议的适配器。
 * @returns 按 `/api/chat` 协议收发消息的适配器，本机默认无需 API 密钥。
 */
export function ollamaChatApi(): ChatApi {
	return {
		async complete(
			model: Model,
			context: Context,
			options: CompleteOptions,
		): Promise<AssistantMessage> {
			// 把 Context 转成 messages，仅在传入 apiKey 时附带 Authorization 头，发送 POST /api/chat 并转换回复。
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
					stream: false,
				}),
			});

			if (!response.ok) {
				throw new Error(`Ollama Chat 请求失败（HTTP ${response.status}）。`);
			}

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

		stream(
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			model: Model,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			context: Context,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			options: CompleteOptions,
		): AssistantMessageStream {
			// 发送 stream: true 请求，用 parseNDJSON() 逐行读取 message.content 并推送标准流式事件；异常时推送 error 事件。
			// TODO: 实现 Ollama 原生 Chat 的流式回复。
			throw new Error("请先完成 ollamaChatApi() 中的 stream()。");
		},
	};
}
