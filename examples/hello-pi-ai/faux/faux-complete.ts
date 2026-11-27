import type { AssistantMessage, Message } from "@earendil-works/pi-ai";

/** 同一次调用中，provider 收到的消息和 Pi 返回的完整回复。 */
export type FauxCompletion = {
	receivedMessages: Message[];
	reply: AssistantMessage;
};

/**
 * 用 Faux 运行一次可重复的模型调用，保留请求和回复供调用方查看。
 * @param prompt 发给 Faux 的用户消息。
 * @param replyTextParts 按顺序组成预设回复的文本块。
 * @returns provider 实际收到的消息和完整的助手消息。
 */
export async function inspectFauxComplete(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	prompt: string,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	replyTextParts: string[],
): Promise<FauxCompletion> {
	// 在回复回调中观察到的是 Pi 实际交给 provider 的消息。
	// TODO: 用 Faux 接收 prompt，返回捕获的消息和包含预设文本块的回复。
	throw new Error("请先在 faux-complete.ts 中完成 inspectFauxComplete()。");
}
