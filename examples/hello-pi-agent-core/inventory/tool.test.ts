import { Agent } from "@earendil-works/pi-agent-core";
import {
	type Context,
	contentText,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { getStock } from "./stock.ts";
import { createStockTool, observeToolAgent } from "./tool.ts";

describe("pi-agent-core 自动工具执行", () => {
	it.skip("Agent 自动执行 lookup_stock 工具、跨两个 Turn 完成回答并触发 tool_execution 事件", async () => {
		const receivedContexts: Context[] = [];
		const faux = fauxProvider();
		faux.setResponses([
			(context) => {
				receivedContexts.push({ ...context, messages: [...context.messages] });
				return fauxAssistantMessage(
					[
						fauxToolCall("lookup_stock", { sku: "KB-75" }, { id: "call-1" }),
						fauxToolCall("lookup_stock", { sku: "MOUSE-02" }, { id: "call-2" }),
					],
					{ stopReason: "toolUse" },
				);
			},
			(context) => {
				receivedContexts.push({ ...context, messages: [...context.messages] });
				const toolResults = context.messages.filter(
					(m) => m.role === "toolResult",
				);
				const summary = toolResults
					.map((m) => contentText(m.content))
					.join(" / ");
				return fauxAssistantMessage(`查询结果：${summary}`);
			},
		]);

		const models = createModels();
		models.setProvider(faux.provider);

		const agent = new Agent({
			initialState: {
				systemPrompt: "你是库存助手。",
				model: faux.getModel(),
				tools: [createStockTool(getStock)],
			},
			streamFn: models.streamSimple.bind(models),
		});

		const started: string[] = [];
		const observer = observeToolAgent(agent, {
			onToolStart: (name) => started.push(name),
		});
		try {
			await agent.prompt("请查询 KB-75 和 MOUSE-02 的库存。");
		} finally {
			observer.unsubscribe();
		}

		// 一次 prompt 内部应自动跑满 2 个 Turn。
		expect(
			observer.eventTypes.filter((type) => type === "turn_start"),
		).toHaveLength(2);
		expect(
			observer.eventTypes.filter((type) => type === "turn_end"),
		).toHaveLength(2);
		expect(started).toEqual(["lookup_stock", "lookup_stock"]);
		expect(observer.executions).toEqual([
			{
				toolCallId: "call-1",
				toolName: "lookup_stock",
				args: { sku: "KB-75" },
				isError: false,
			},
			{
				toolCallId: "call-2",
				toolName: "lookup_stock",
				args: { sku: "MOUSE-02" },
				isError: false,
			},
		]);

		// 第 2 个 Turn 发给模型的请求里应包含两条 toolResult。
		expect(receivedContexts).toHaveLength(2);
		const secondTurnResults = receivedContexts[1]?.messages.filter(
			(m) => m.role === "toolResult",
		);
		expect(secondTurnResults).toHaveLength(2);
		expect(observer.replies).toEqual([
			'查询结果：{"sku":"KB-75","quantity":7} / {"sku":"MOUSE-02","quantity":0}',
		]);
	});

	it.skip("工具 execute() 抛出错误时，Agent 自动捕获并以 isError: true 回传给模型", async () => {
		let seenErrorResult: { isError: boolean; text: string } | undefined;
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(
				fauxToolCall("lookup_stock", { sku: "BAD-99" }, { id: "call-bad" }),
				{ stopReason: "toolUse" },
			),
			(context) => {
				const last = context.messages.at(-1);
				if (last?.role === "toolResult") {
					seenErrorResult = {
						isError: last.isError,
						text: contentText(last.content),
					};
				}
				return fauxAssistantMessage("未找到编号 BAD-99，请核对商品编号。");
			},
		]);

		const models = createModels();
		models.setProvider(faux.provider);

		const agent = new Agent({
			initialState: {
				systemPrompt: "你是库存助手。",
				model: faux.getModel(),
				tools: [createStockTool(getStock)],
			},
			streamFn: models.streamSimple.bind(models),
		});

		const observer = observeToolAgent(agent);
		try {
			await agent.prompt("查一下 BAD-99 的库存。");
		} finally {
			observer.unsubscribe();
		}

		expect(seenErrorResult?.isError).toBe(true);
		expect(seenErrorResult?.text).toContain("BAD-99");
		expect(observer.executions).toEqual([
			{
				toolCallId: "call-bad",
				toolName: "lookup_stock",
				args: { sku: "BAD-99" },
				isError: true,
			},
		]);
		expect(observer.replies).toEqual(["未找到编号 BAD-99，请核对商品编号。"]);
	});

	it.skip("observeToolAgent 在调用 unsubscribe() 后停止接收后续事件", async () => {
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage("第一次。"),
			fauxAssistantMessage("第二次。"),
		]);
		const models = createModels();
		models.setProvider(faux.provider);

		const agent = new Agent({
			initialState: {
				model: faux.getModel(),
				tools: [createStockTool(getStock)],
			},
			streamFn: models.streamSimple.bind(models),
		});

		const observer = observeToolAgent(agent);
		await agent.prompt("你好");
		observer.unsubscribe();

		const countBefore = observer.eventTypes.length;
		await agent.prompt("再来一次");
		expect(observer.eventTypes).toHaveLength(countBefore);
	});
});
