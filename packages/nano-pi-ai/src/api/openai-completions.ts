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

/** Chat Completions 请求中的消息项。 */
type ChatCompletionMessage = {
	role: "system" | "user" | "assistant";
	content: string;
};

/** Chat Completions 回复中本例要读取的字段。 */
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

/** 把库内统一上下文转换成 Chat Completions 请求体所需的消息数组。 */
function convertMessages(context: Context): ChatCompletionMessage[] {
	const messages: ChatCompletionMessage[] = [];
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

/** 把服务端返回的 finish_reason 映射为库内统一的 StopReason。 */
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
 * @returns 按 `/chat/completions` 协议收发消息的适配器。
 */
export function openAICompletionsApi(): ChatApi {
	return {
		async complete(
			model: Model,
			context: Context,
			options: CompleteOptions,
		): Promise<AssistantMessage> {
			if (!options.apiKey) {
				throw new Error("Chat Completions 请求需要提供 apiKey。");
			}
			// 把库内统一的 Context 转成 Chat Completions 消息数组，并用 options.fetch ?? fetch 发起请求。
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

			// 错误响应可能没有 JSON，先把 HTTP 状态交给调用方。
			if (!response.ok) {
				throw new Error(`Chat Completions 请求失败（HTTP ${response.status}）。`);
			}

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

		stream(
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			model: Model,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			context: Context,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			options: CompleteOptions,
		): AssistantMessageStream {
			// 发送 stream: true 请求，用 parseSSE() 读取 delta.content 并推送标准流式事件；异常时推送 error 事件。
			// TODO: 实现 Chat Completions 的流式回复。
			throw new Error("请先完成 openAICompletionsApi() 中的 stream()。");
		},
	};
}
