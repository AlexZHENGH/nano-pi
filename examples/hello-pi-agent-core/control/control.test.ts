import { Agent, type AgentToolResult } from "@earendil-works/pi-agent-core";
import {
	type Context,
	contentText,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { createStockTool } from "../inventory/tool.ts";
import {
	createAdjustStockTool,
	createToolHooks,
	queueFollowUp,
	queueSteer,
} from "./control.ts";

describe("pi-agent-core 工具拦截钩子与消息队列", () => {
	it.skip("beforeToolCall 在只读模式下拦截 adjust_stock 且不调用 execute()，关闭只读后正常放行", async () => {
		let executeCalls = 0;
		let stockCount = 7;
		let readOnly = true;
		let blockedErrorText = "";

		const faux = fauxProvider();
		faux.setResponses([
			// 第 1 次 prompt：只读模式下尝试修改库存，被拦截后模型向用户说明。
			fauxAssistantMessage(
				fauxToolCall(
					"adjust_stock",
					{ sku: "KB-75", delta: 5 },
					{ id: "adj-1" },
				),
				{ stopReason: "toolUse" },
			),
			(context) => {
				const last = context.messages.at(-1);
				if (last?.role === "toolResult" && last.isError) {
					blockedErrorText = contentText(last.content);
				}
				return fauxAssistantMessage("当前为只读模式，无法修改库存。");
			},
			// 第 2 次 prompt：关闭只读后再次修改库存，正常执行。
			fauxAssistantMessage(
				fauxToolCall(
					"adjust_stock",
					{ sku: "KB-75", delta: 5 },
					{ id: "adj-2" },
				),
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("已为 KB-75 补货 5 件，当前共 12 件。"),
		]);

		const models = createModels();
		models.setProvider(faux.provider);

		const hooks = createToolHooks({ isReadOnly: () => readOnly });
		const agent = new Agent({
			initialState: {
				model: faux.getModel(),
				tools: [
					createAdjustStockTool((sku, delta) => {
						executeCalls += 1;
						if (sku !== "KB-75") return undefined;
						stockCount += delta;
						return stockCount;
					}),
				],
			},
			streamFn: models.streamSimple.bind(models),
			beforeToolCall: hooks.beforeToolCall,
			afterToolCall: hooks.afterToolCall,
		});

		await agent.prompt("给 KB-75 补货 5 件。");
		expect(executeCalls).toBe(0);
		expect(stockCount).toBe(7);
		expect(blockedErrorText).toContain("只读");

		readOnly = false;
		await agent.prompt("再试一次，给 KB-75 补货 5 件。");
		expect(executeCalls).toBe(1);
		expect(stockCount).toBe(12);
	});

	it.skip("afterToolCall 为成功的工具结果追加 audited: true 详情", async () => {
		const audited: { toolName: string; details: Record<string, unknown> }[] =
			[];
		let endDetails: unknown;

		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(
				fauxToolCall("lookup_stock", { sku: "KB-75" }, { id: "stock-1" }),
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("KB-75 当前有 7 件。"),
		]);

		const models = createModels();
		models.setProvider(faux.provider);

		const hooks = createToolHooks({
			isReadOnly: () => true,
			onAudit: (toolName, details) => audited.push({ toolName, details }),
		});
		const agent = new Agent({
			initialState: {
				model: faux.getModel(),
				tools: [createStockTool((sku) => (sku === "KB-75" ? 7 : undefined))],
			},
			streamFn: models.streamSimple.bind(models),
			beforeToolCall: hooks.beforeToolCall,
			afterToolCall: hooks.afterToolCall,
		});

		const unsubscribe = agent.subscribe((event) => {
			if (event.type === "tool_execution_end") {
				const result: AgentToolResult<unknown> | undefined = event.result;
				endDetails = result?.details;
			}
		});
		try {
			await agent.prompt("查一下 KB-75 库存。");
		} finally {
			unsubscribe();
		}

		expect(audited).toEqual([
			{
				toolName: "lookup_stock",
				details: { sku: "KB-75", quantity: 7, audited: true },
			},
		]);
		expect(endDetails).toEqual({ sku: "KB-75", quantity: 7, audited: true });
	});

	it.skip("queueSteer 在工具 Turn 后立刻插入，queueFollowUp 等到原本要结束时才续跑", async () => {
		const turnInputs: string[][] = [];
		const faux = fauxProvider();
		faux.setResponses([
			// Turn 1：模型请求查询 KB-75。
			(context: Context) => {
				turnInputs.push(
					context.messages
						.filter((m) => m.role === "user")
						.map((m) => contentText(m.content)),
				);
				return fauxAssistantMessage(
					fauxToolCall("lookup_stock", { sku: "KB-75" }, { id: "stock-1" }),
					{ stopReason: "toolUse" },
				);
			},
			// Turn 2：收到工具结果的同时，应立刻收到 steering 插话（此时还不应包含 followUp）。
			(context: Context) => {
				turnInputs.push(
					context.messages
						.filter((m) => m.role === "user")
						.map((m) => contentText(m.content)),
				);
				return fauxAssistantMessage("好的，只汇报键盘：KB-75 有 7 件。");
			},
			// Turn 3：原本要结束时，followUp 队列触发续跑。
			(context: Context) => {
				turnInputs.push(
					context.messages
						.filter((m) => m.role === "user")
						.map((m) => contentText(m.content)),
				);
				return fauxAssistantMessage("总结：库存充足，无需补货。");
			},
		]);

		const models = createModels();
		models.setProvider(faux.provider);

		const agent = new Agent({
			initialState: {
				model: faux.getModel(),
				tools: [
					createStockTool((sku) => {
						// 模拟在工具执行期间同时排入一条 steer 和一条 followUp。
						queueSteer(agent, "先别管鼠标，只汇报键盘。");
						queueFollowUp(agent, "最后给一句简短总结。");
						return sku === "KB-75" ? 7 : undefined;
					}),
				],
			},
			streamFn: models.streamSimple.bind(models),
		});

		await agent.prompt("查一下 KB-75 库存。");

		expect(turnInputs).toEqual([
			["查一下 KB-75 库存。"],
			["查一下 KB-75 库存。", "先别管鼠标，只汇报键盘。"],
			[
				"查一下 KB-75 库存。",
				"先别管鼠标，只汇报键盘。",
				"最后给一句简短总结。",
			],
		]);
	});
});
