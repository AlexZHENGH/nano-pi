import type { AssistantMessage, ChatApi, CompleteOptions, Context, Model } from "../types.ts";

/**
 * 创建兼容 OpenAI Chat Completions 协议的适配器。
 * @returns 按 `/chat/completions` 协议收发消息的适配器。
 */
export function openAICompletionsApi(): ChatApi {
	return {
		async complete(
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			model: Model,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			context: Context,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			options: CompleteOptions,
		): Promise<AssistantMessage> {
			// 把库内统一的 Context 转成 Chat Completions 消息数组，并用 options.fetch ?? fetch 发起请求。
			// TODO: 发送 Chat Completions 请求并把回复转换成 AssistantMessage。
			throw new Error("请先完成 openAICompletionsApi() 中的 complete()。");
		},
	};
}
