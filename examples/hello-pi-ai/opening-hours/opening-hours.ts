import {
	type Api,
	type Context,
	contentText,
	type Model,
	type Models,
	type Tool,
	type ToolCall,
	type ToolResultMessage,
	type UserMessage,
	validateToolCall,
} from "@earendil-works/pi-ai";
import { obj, type Static, str } from "@earendil-works/pi-schema";

const prompt = "请查一下图书馆北馆今天几点开馆、几点闭馆。";
const hoursByBranch = new Map([["北馆", "09:00 至 17:00"]]);
const OpeningHoursArgs = obj({ branch: str() });
type OpeningHoursArgs = Static<typeof OpeningHoursArgs>;

/** 声明模型可以调用的开馆时间查询。 */
export const openingHoursTool: Tool = {
	name: "get_opening_hours",
	description: "按分馆名称查询今天的开馆时间。",
	parameters: OpeningHoursArgs,
};

/**
 * 按分馆查询今天的开馆时间。
 * @param args 通过校验的查询参数。
 * @returns 开馆时间，查不到时返回提示。
 */
function getOpeningHours(args: OpeningHoursArgs): string {
	return hoursByBranch.get(args.branch) ?? "开馆时间暂未公布";
}

/**
 * 执行模型请求的开馆查询，直到模型给出最终回复。
 * @param models 已登记 provider 的模型集合。
 * @param model 本次请求使用的模型。
 * @param writeLine 接收终端输出的函数。
 * @returns 可供网页展示的每次工具调用和对应结果。
 */
export async function runOpeningHours(
	models: Models,
	model: Model<Api>,
	writeLine: (line: string) => void,
) {
	const user: UserMessage = {
		role: "user",
		content: prompt,
		timestamp: Date.now(),
	};
	const tools = [openingHoursTool];
	const context: Context = { messages: [user], tools };
	const exchanges: { call: ToolCall; result: ToolResultMessage }[] = [];
	writeLine(`[User] ${user.content}`);

	while (true) {
		const reply = await models.complete(model, context);
		if (reply.stopReason === "error" || reply.stopReason === "aborted") {
			throw new Error(reply.errorMessage ?? "开馆时间查询的模型请求未完成。");
		}

		const calls = reply.content.filter((block) => block.type === "toolCall");
		if (calls.length === 0) {
			writeLine(`[Assistant] ${contentText(reply.content)}`);
			return exchanges;
		}

		// 下一轮要看到原助手消息，以及与各个调用 ID 对应的结果。
		context.messages.push(reply);
		for (const call of calls) {
			writeLine(`[Tool Call] ${call.name} ${JSON.stringify(call.arguments)}`);
			const args: OpeningHoursArgs = validateToolCall(tools, call);
			const hours = getOpeningHours(args);
			const result: ToolResultMessage = {
				role: "toolResult",
				toolCallId: call.id,
				toolName: call.name,
				content: [{ type: "text", text: hours }],
				isError: false,
				timestamp: Date.now(),
			};
			context.messages.push(result);
			exchanges.push({ call, result });
			writeLine(`[Tool Result] ${hours}`);
		}
	}
}
