import {
	type Api,
	type Context,
	contentText,
	type Model,
	type Models,
	type Tool,
	type ToolResultMessage,
	type UserMessage,
	validateToolCall,
} from "nano-pi-ai";
import { obj, type Static, str } from "nano-pi-schema";

const StockArgs = obj({ sku: str() });
type StockArgs = Static<typeof StockArgs>;

/** 让模型提供 SKU，由应用决定何时执行查询。 */
const stockTool: Tool = {
	name: "lookup_stock",
	description: "按 SKU 查询商品的可用库存件数。",
	parameters: StockArgs,
};

/**
 * 回答库存问题，并把查询结果和最终回复交给终端。
 * 与第 2 章官方示例 `examples/hello-pi-ai/inventory-tool.ts` 的业务循环完全一致，
 * 仅把底层依赖替换为自实现的 `nano-pi-ai` 和 `nano-pi-schema`。
 * @param models 已登记 provider 的模型集合。
 * @param model 本次请求使用的模型。
 * @param prompt 发给模型的用户问题。
 * @param lookupStock 按 SKU 读取可用件数的函数。
 * @param writeLine 接收回复和提示的输出函数。
 */
export async function answerStockQuestion(
	models: Models,
	model: Model<Api>,
	prompt: string,
	lookupStock: (sku: string) => number,
	writeLine: (line: string) => void,
): Promise<void> {
	const user: UserMessage = {
		role: "user",
		content: prompt,
		timestamp: Date.now(),
	};
	const tools = [stockTool];
	const context: Context = { messages: [user], tools };

	while (true) {
		const reply = await models.complete(model, context);
		if (reply.stopReason === "error") {
			throw new Error(reply.errorMessage ?? "库存查询的模型请求未完成。");
		}

		// 筛选出本轮助手消息中的所有工具调用块；若没有调用，说明模型已经给出最终回答。
		const calls = reply.content.filter((block) => block.type === "toolCall");
		if (calls.length === 0) {
			const text = contentText(reply.content);
			if (text) writeLine(`[Assistant] ${text}`);
			if (!context.messages.some((message) => message.role === "toolResult")) {
				writeLine("本次未查询库存。");
			}
			return;
		}

		// 把原助手消息和这一轮的所有工具结果按顺序留给下一次请求。
		context.messages.push(reply);
		for (const call of calls) {
			writeLine(`[Tool Call] ${call.name} ${JSON.stringify(call.arguments)}`);
			let sku: string;
			try {
				const args: StockArgs = validateToolCall(tools, call);
				sku = args.sku;
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				writeLine(`库存工具参数校验失败。\n${reason}`);
				return;
			}

			const text = JSON.stringify({ sku, quantity: lookupStock(sku) });
			const result: ToolResultMessage = {
				role: "toolResult",
				toolCallId: call.id,
				toolName: call.name,
				content: [{ type: "text", text }],
				isError: false,
				timestamp: Date.now(),
			};
			context.messages.push(result);
			writeLine(`[Tool Result] ${text}`);
		}
	}
}
