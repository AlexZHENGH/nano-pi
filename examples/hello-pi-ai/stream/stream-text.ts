import type {
	Api,
	AssistantMessage,
	Context,
	Model,
	Models,
} from "@earendil-works/pi-ai";

/**
 * 逐段交付文本增量，并在流结束后返回完整回复。
 * @param models 已登记 provider 的模型集合。
 * @param model 本次请求使用的模型描述。
 * @param context 发给模型的对话上下文。
 * @param onText 收到文本增量时调用的输出函数。
 * @returns Pi 提供的最终助手消息。
 */
export async function streamText(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	models: Models,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	model: Model<Api>,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	context: Context,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	onText: (delta: string) => void,
): Promise<AssistantMessage> {
	// 让调用方在最终消息可用之前就能显示收到的文字。
	// TODO: 消费文本增量，并返回流的最终消息。
	throw new Error("请先在 stream-text.ts 中完成 streamText()。");
}
