import type { Model, Provider } from "@earendil-works/pi-ai";

/**
 * 向指定模型发送一条用户消息，将完整回复写到终端。
 * @param provider 提供模型和请求实现的 provider。
 * @param model 本次请求选中的模型。
 * @param prompt 发给模型的用户消息。
 * @param writeLine 接收回复文本的终端输出函数。
 */
export async function runComplete(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	provider: Provider,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	model: Model<string>,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	prompt: string,
	writeLine: (line: string) => void,
): Promise<void> {
	// 通过模型所属的 provider 发出请求，等回复完整后再输出。
	// TODO: 注册 provider，发送 prompt，并用 contentText() 取出回复文字。
	writeLine("请先在 complete.ts 中完成 runComplete()。");
}
