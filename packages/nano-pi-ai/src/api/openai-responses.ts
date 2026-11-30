import type { AssistantMessage, ChatApi, CompleteOptions, Context, Model } from "../types.ts";

/**
 * 创建兼容 OpenAI Responses 协议的适配器。
 * @returns 按 `/responses` 协议收发消息的适配器。
 */
export function openAIResponsesApi(): ChatApi {
	return {
		async complete(
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			model: Model,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			context: Context,
			// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
			options: CompleteOptions,
		): Promise<AssistantMessage> {
			// 检查 apiKey，把 Context 转成 instructions / input，发送 POST /responses 并从 output 提取文本块。
			// TODO: 发送 OpenAI Responses 请求并把回复转换成 AssistantMessage。
			throw new Error("请先完成 openAIResponsesApi() 中的 complete()。");
		},
	};
}
