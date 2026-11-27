import type { Api, Model, Models } from "@earendil-works/pi-ai";

/**
 * 回答库存问题，并把查询结果和最终回复交给终端。
 * @param models 已登记 provider 的模型集合。
 * @param model 本次请求使用的模型。
 * @param prompt 发给模型的用户问题。
 * @param lookupStock 按 SKU 读取可用件数的函数。
 * @param writeLine 接收回复和提示的输出函数。
 */
export async function answerStockQuestion(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	models: Models,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	model: Model<Api>,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	prompt: string,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	lookupStock: (sku: string) => number,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	writeLine: (line: string) => void,
): Promise<void> {
	// 保留模型的原始助手消息，让工具结果能与对应的调用一起回传。
	// TODO: 定义工具并完成库存查询，按模型的返回显示结果或提示。
	throw new Error("请先在 inventory-tool.ts 中完成 answerStockQuestion()。");
}
