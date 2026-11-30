import type {
	AssistantMessage,
	ChatApi,
	CompleteOptions,
	Context,
	Model,
	StopReason,
} from "../types.ts";
import { contentText } from "../utils/text.ts";

/** Responses API 请求中的消息输入项。 */
type ResponsesInputMessage = {
	role: "user" | "assistant";
	content: string;
};

/** Responses API 回复中本例需要读取的字段。 */
type ResponsesBody = {
	status?: string | null;
	incomplete_details?: { reason?: string | null } | null;
	output?: {
		type?: string;
		summary?: { type?: string; text?: string | null }[];
		content?: { type?: string; text?: string | null }[];
	}[];
};

/** 把库内统一消息转换成 Responses API 的 input 数组。 */
function convertInput(context: Context): ResponsesInputMessage[] {
	return context.messages.map((message) => {
		if (message.role === "user") {
			return { role: "user", content: message.content };
		}
		return { role: "assistant", content: contentText(message.content) };
	});
}

/** 从 Responses API 的 output 数组中按顺序收集思考摘要与 output_text 文本块。 */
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

/** 把 Responses API 的 status 与 incomplete_details 映射为库内统一的 StopReason。 */
function mapStopReason(body: ResponsesBody): StopReason {
	if (body.status === "incomplete" && body.incomplete_details?.reason === "max_output_tokens") {
		return "length";
	}
	return "stop";
}

/**
 * 创建兼容 OpenAI Responses 协议的适配器。
 * @returns 按 `/responses` 协议收发消息的适配器。
 */
export function openAIResponsesApi(): ChatApi {
	return {
		async complete(
			model: Model,
			context: Context,
			options: CompleteOptions,
		): Promise<AssistantMessage> {
			// 检查 apiKey，把 Context 转成 instructions / input，发送 POST /responses 并从 output 提取文本块。
			if (!options.apiKey) {
				throw new Error("OpenAI Responses 请求需要提供 apiKey。");
			}

			const fetchFn = options.fetch ?? globalThis.fetch;
			const baseUrl = model.baseUrl.replace(/\/$/, "");
			const payload: Record<string, unknown> = {
				model: model.id,
				input: convertInput(context),
				stream: false,
			};
			if (context.systemPrompt) {
				payload.instructions = context.systemPrompt;
			}

			const response = await fetchFn(`${baseUrl}/responses`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${options.apiKey}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(payload),
			});

			// 错误响应可能没有 JSON，先把 HTTP 状态交给调用方。
			if (!response.ok) {
				throw new Error(`OpenAI Responses 请求失败（HTTP ${response.status}）。`);
			}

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
	};
}
