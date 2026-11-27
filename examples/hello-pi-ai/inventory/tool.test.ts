import {
	contentText,
	createModels,
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
	type Message,
	type ToolCall,
} from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { answerStockQuestion } from "./tool.ts";

const prompt = "请查编号 K-TEST 的可用库存。";

/** 每个测试使用独立的 provider 和回复队列。 */
function scriptedModel(...responses: FauxResponseStep[]) {
	const faux = fauxProvider();
	faux.setResponses(responses);
	const models = createModels();
	models.setProvider(faux.provider);
	return { models, model: faux.getModel() };
}

/**
 * 按请求中实际声明的工具名称生成调用，测试无需知道实现选了什么名称。
 * @param argumentsList 模型在这一轮发送的每组工具参数。
 * @param firstCallNumber 本轮第一个调用的编号，用来让各轮的 ID 保持不同。
 * @returns Faux 收到这一轮请求时执行的回复函数。
 */
function requestStock(
	argumentsList: ToolCall["arguments"][],
	firstCallNumber = 1,
): FauxResponseStep {
	return (context) => {
		// Pi 会把请求中的 tools 放入 provider 收到的系统消息。
		const system = context.messages.find(
			(message) => message.role === "system",
		);
		const tool = system?.toolsAdded?.[0];
		if (!tool) return fauxAssistantMessage("没有看到库存工具。");

		return fauxAssistantMessage(
			[
				fauxText("我先查一下。"),
				...argumentsList.map((args, index) =>
					fauxToolCall(tool.name, args, {
						id: `stock-call-${firstCallNumber + index}`,
					}),
				),
			],
			{
				stopReason: "toolUse",
				responseId: `stock-response-${firstCallNumber}`,
			},
		);
	};
}

it.skip("查询库存并回传原助手消息和匹配的工具结果", async () => {
	let receivedMessages: Message[] = [];
	const { models, model } = scriptedModel(
		requestStock([{ sku: "K-TEST" }]),
		(context) => {
			receivedMessages = context.messages;
			const result = context.messages.at(-1);
			if (result?.role !== "toolResult")
				return fauxAssistantMessage("未收到查询结果。");
			const { quantity } = JSON.parse(contentText(result.content));
			return fauxAssistantMessage(`查到了，可用库存为 ${quantity} 件。`);
		},
	);
	const lookupStock = vi.fn<(sku: string) => number>().mockReturnValue(13);
	const output: string[] = [];

	await answerStockQuestion(models, model, prompt, lookupStock, (line) =>
		output.push(line),
	);

	expect(lookupStock).toHaveBeenCalledExactlyOnceWith("K-TEST");
	// 系统消息由 Pi 整理，接下来这三条应当按对话发生的顺序送到 provider。
	expect(
		receivedMessages.filter((message) => message.role !== "system"),
	).toMatchObject([
		{ role: "user", content: prompt },
		{
			role: "assistant",
			responseId: "stock-response-1",
			content: [
				{ type: "text", text: "我先查一下。" },
				{ type: "toolCall", id: "stock-call-1", arguments: { sku: "K-TEST" } },
			],
		},
		{ role: "toolResult", toolCallId: "stock-call-1", isError: false },
	]);
	const [firstToolCall] =
		receivedMessages
			.find((message) => message.role === "assistant")
			?.content.filter((block) => block.type === "toolCall") ?? [];
	const result = receivedMessages.at(-1);
	expect(result?.role).toBe("toolResult");
	if (result?.role !== "toolResult")
		throw new Error("第二次请求缺少工具结果。");
	expect(result.toolName).toBe(firstToolCall?.name);
	expect(JSON.parse(contentText(result.content))).toEqual({
		sku: "K-TEST",
		quantity: 13,
	});
	expect(output.join("\n")).toContain("查到了，可用库存为 13 件。");
});

it.skip("模型直接回答时保留回复并提示本次未查询库存", async () => {
	const nextReply = vi.fn(() => fauxAssistantMessage("意外的第二次请求。"));
	const { models, model } = scriptedModel(
		fauxAssistantMessage("请先确认商品编号。"),
		nextReply,
	);
	const lookupStock = vi.fn<(sku: string) => number>();
	const output: string[] = [];

	await answerStockQuestion(models, model, prompt, lookupStock, (line) =>
		output.push(line),
	);

	expect(lookupStock).not.toHaveBeenCalled();
	expect(nextReply).not.toHaveBeenCalled();
	expect(output.join("\n")).toContain("请先确认商品编号。");
	expect(output.join("\n")).toContain("未查询库存");
});

it.skip("参数缺少 sku 时报告错误，避免执行库存查询", async () => {
	const nextReply = vi.fn(() => fauxAssistantMessage("意外的第二次请求。"));
	const { models, model } = scriptedModel(requestStock([{}]), nextReply);
	const lookupStock = vi.fn<(sku: string) => number>();
	const output: string[] = [];

	await answerStockQuestion(models, model, prompt, lookupStock, (line) =>
		output.push(line),
	);

	expect(lookupStock).not.toHaveBeenCalled();
	expect(nextReply).not.toHaveBeenCalled();
	expect(output.join("\n")).toMatch(/sku/i);
});

it.skip("处理同一轮的多个调用，并接着处理下一轮调用", async () => {
	let finalMessages: Message[] = [];
	const { models, model } = scriptedModel(
		requestStock([{ sku: "K-TEST" }, { sku: "K-BACKUP" }]),
		requestStock([{ sku: "K-NEW" }], 3),
		(context) => {
			// 第三次请求应带上前两轮的助手消息及其工具结果。
			finalMessages = context.messages;
			return fauxAssistantMessage("三件商品都查到了。");
		},
	);
	const stock = new Map([
		["K-TEST", 13],
		["K-BACKUP", 4],
		["K-NEW", 8],
	]);
	const output: string[] = [];

	await answerStockQuestion(
		models,
		model,
		"请查询 K-TEST、K-BACKUP 和 K-NEW 的库存。",
		(sku) => stock.get(sku) ?? 0,
		(line) => output.push(line),
	);

	expect(
		finalMessages.filter((message) => message.role !== "system"),
	).toMatchObject([
		{ role: "user" },
		{ role: "assistant", responseId: "stock-response-1" },
		{ role: "toolResult", toolCallId: "stock-call-1" },
		{ role: "toolResult", toolCallId: "stock-call-2" },
		{ role: "assistant", responseId: "stock-response-3" },
		{ role: "toolResult", toolCallId: "stock-call-3" },
	]);
	expect(
		finalMessages
			.filter((message) => message.role === "toolResult")
			.map((result) => JSON.parse(contentText(result.content))),
	).toEqual([
		{ sku: "K-TEST", quantity: 13 },
		{ sku: "K-BACKUP", quantity: 4 },
		{ sku: "K-NEW", quantity: 8 },
	]);
	expect(output.join("\n")).toContain("三件商品都查到了。");
});
