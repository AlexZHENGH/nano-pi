import type { AssistantMessage, ChatApi, CompleteOptions, Context, Model } from "../types.ts";

/**
 * 创建 Ollama 原生 Chat 协议的适配器。
 * @returns 按 `/api/chat` 协议收发消息的适配器，本机默认无需 API 密钥。
 */
export function ollamaChatApi(): ChatApi {
	return {
		async complete(
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			model: Model,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			context: Context,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			options: CompleteOptions,
		): Promise<AssistantMessage> {
			// 把 Context 转成 messages，仅在传入 apiKey 时附带 Authorization 头，发送 POST /api/chat 并转换回复。
			// TODO: 发送 Ollama 原生 Chat 请求并把回复转换成 AssistantMessage。
			throw new Error("请先完成 ollamaChatApi() 中的 complete()。");
		},
	};
}
