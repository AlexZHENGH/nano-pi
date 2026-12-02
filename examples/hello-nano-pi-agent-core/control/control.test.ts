import { Agent, type StreamFn } from "nano-pi-agent-core";
import {
	type AssistantMessage,
	type Context,
	contentText,
	createAssistantMessageEventStream,
	type Model,
	type ToolCall,
} from "nano-pi-ai";
import { describe, expect, it } from "vitest";
import { createStockTool } from "../inventory/tool.ts";
import {
	createAdjustStockTool,
	createToolHooks,
	queueFollowUp,
	queueSteer,
} from "./control.ts";

const TEST_MODEL: Model = {
	id: "mock-control",
	name: "mock-control",
	provider: "mock",
	api: "openai-completions",
	baseUrl: "https://example.invalid/v1",
};

type ScriptTurn =
	| { type: "toolCalls"; calls: ToolCall[] }
	| { type: "text"; text: string }
	| ((
			context: Context,
	  ) =>
			| { type: "toolCalls"; calls: ToolCall[] }
			| { type: "text"; text: string });

/** 构造按轮次返回工具调用或文本回复的离线 `StreamFn`。 */
function createScriptedStreamFn(turns: ScriptTurn[]): StreamFn {
	let turnIndex = 0;

	return (model, context) => {
		const rawTurn = turns[turnIndex++];
		const turn = typeof rawTurn === "function" ? rawTurn(context) : rawTurn;
		const stream = createAssistantMessageEventStream();

		void (async () => {
			if (!turn || turn.type === "text") {
				const text = turn?.text ?? "完成。";
				const finalMessage: AssistantMessage = {
					role: "assistant",
					content: [{ type: "text", text }],
					api: model.api,
					provider: model.provider,
					model: model.id,
					stopReason: "stop",
					timestamp: Date.now(),
				};
				stream.push({
					type: "start",
					partial: { ...finalMessage, content: [] },
				});
				stream.push({
					type: "text_start",
					contentIndex: 0,
					partial: finalMessage,
				});
				stream.push({
					type: "text_delta",
					contentIndex: 0,
					delta: text,
					partial: finalMessage,
				});
				stream.push({
					type: "text_end",
					contentIndex: 0,
					content: text,
					partial: finalMessage,
				});
				stream.push({ type: "done", reason: "stop", message: finalMessage });
				stream.end();
				return;
			}

			const finalMessage: AssistantMessage = {
				role: "assistant",
				content: turn.calls,
				api: model.api,
				provider: model.provider,
				model: model.id,
				stopReason: "toolUse",
				timestamp: Date.now(),
			};
			stream.push({ type: "start", partial: { ...finalMessage, content: [] } });
			for (const [index, toolCall] of turn.calls.entries()) {
				stream.push({
					type: "toolcall_start",
					contentIndex: index,
					partial: finalMessage,
				});
				stream.push({
					type: "toolcall_end",
					contentIndex: index,
					toolCall,
					partial: finalMessage,
				});
			}
			stream.push({ type: "done", reason: "toolUse", message: finalMessage });
			stream.end();
		})();

		return stream;
	};
}

describe("nano-pi-agent-core 工具钩子、双消息队列与 continue()", () => {
	it.skip("beforeToolCall 只读拦截跳过 execute() 与 afterToolCall，关闭只读后放行并追加审计标记", async () => {
		let executeCalls = 0;
		let stockCount = 7;
		let readOnly = true;
		let blockedText = "";
		const audited: { toolName: string; details: Record<string, unknown> }[] =
			[];
		const endDetails: unknown[] = [];

		const hooks = createToolHooks({
			isReadOnly: () => readOnly,
			onAudit: (toolName, details) => audited.push({ toolName, details }),
		});

		const agent = new Agent({
			initialState: {
				model: TEST_MODEL,
				tools: [
					createAdjustStockTool((sku, delta) => {
						executeCalls += 1;
						if (sku !== "KB-75") return undefined;
						stockCount += delta;
						return stockCount;
					}),
				],
			},
			streamFn: createScriptedStreamFn([
				{
					type: "toolCalls",
					calls: [
						{
							type: "toolCall",
							id: "adj-1",
							name: "adjust_stock",
							arguments: { sku: "KB-75", delta: 5 },
						},
					],
				},
				(context) => {
					const last = context.messages.at(-1);
					if (last?.role === "toolResult" && last.isError) {
						blockedText = contentText(last.content);
					}
					return { type: "text", text: "当前为只读模式，无法修改库存。" };
				},
				{
					type: "toolCalls",
					calls: [
						{
							type: "toolCall",
							id: "adj-2",
							name: "adjust_stock",
							arguments: { sku: "KB-75", delta: 5 },
						},
					],
				},
				{ type: "text", text: "已为 KB-75 补货 5 件，当前共 12 件。" },
			]),
			beforeToolCall: hooks.beforeToolCall,
			afterToolCall: hooks.afterToolCall,
		});

		const unsubscribe = agent.subscribe((event) => {
			if (event.type === "tool_execution_end") {
				endDetails.push(event.result.details);
			}
		});
		try {
			await agent.prompt("给 KB-75 补货 5 件。");
			expect(executeCalls).toBe(0);
			expect(stockCount).toBe(7);
			expect(blockedText).toContain("只读");
			// 被 beforeToolCall 拦截时不触发 afterToolCall 审计。
			expect(audited).toEqual([]);

			readOnly = false;
			await agent.prompt("再试一次，给 KB-75 补货 5 件。");
			expect(executeCalls).toBe(1);
			expect(stockCount).toBe(12);
			expect(audited).toEqual([
				{
					toolName: "adjust_stock",
					details: { sku: "KB-75", delta: 5, quantity: 12, audited: true },
				},
			]);
			expect(endDetails[1]).toEqual({
				sku: "KB-75",
				delta: 5,
				quantity: 12,
				audited: true,
			});
		} finally {
			unsubscribe();
		}
	});

	it.skip("steer() 在工具 Turn 后立即注入且优先于 followUp()，支持 one-at-a-time 与 all 模式", async () => {
		const seenUserPrompts: string[][] = [];

		const agent = new Agent({
			initialState: {
				model: TEST_MODEL,
				tools: [createStockTool((sku) => (sku === "KB-75" ? 12 : undefined))],
			},
			streamFn: createScriptedStreamFn([
				(context) => {
					seenUserPrompts.push(
						context.messages
							.filter((message) => message.role === "user")
							.map((message) => message.content),
					);
					return {
						type: "toolCalls",
						calls: [
							{
								type: "toolCall",
								id: "stock-1",
								name: "lookup_stock",
								arguments: { sku: "KB-75" },
							},
						],
					};
				},
				(context) => {
					seenUserPrompts.push(
						context.messages
							.filter((message) => message.role === "user")
							.map((message) => message.content),
					);
					return { type: "text", text: "收到转向指示，只汇报键盘库存 12 件。" };
				},
				(context) => {
					seenUserPrompts.push(
						context.messages
							.filter((message) => message.role === "user")
							.map((message) => message.content),
					);
					return { type: "text", text: "总结：KB-75 充足。" };
				},
			]),
		});

		const unsubscribe = agent.subscribe((event) => {
			// 工具刚执行完时同时排入 steer 与 followUp，验证 steer 优先注入、followUp 延后到结束前执行。
			if (event.type === "tool_execution_end") {
				queueFollowUp(agent, "最后给出一句总结。");
				queueSteer(agent, "跳过鼠标，只看键盘。");
			}
		});
		try {
			await agent.prompt("查一下 KB-75 和 MOUSE-02。");
		} finally {
			unsubscribe();
		}

		expect(seenUserPrompts).toEqual([
			["查一下 KB-75 和 MOUSE-02。"],
			["查一下 KB-75 和 MOUSE-02。", "跳过鼠标，只看键盘。"],
			[
				"查一下 KB-75 和 MOUSE-02。",
				"跳过鼠标，只看键盘。",
				"最后给出一句总结。",
			],
		]);

		// 验证 followUpMode = "all" 时两条追问会一次性全部注入。
		const batchSeen: string[][] = [];
		const batchAgent = new Agent({
			initialState: { model: TEST_MODEL },
			followUpMode: "all",
			streamFn: createScriptedStreamFn([
				(context) => {
					batchSeen.push(
						context.messages
							.filter((message) => message.role === "user")
							.map((message) => message.content),
					);
					return { type: "text", text: "第一轮完成。" };
				},
				(context) => {
					batchSeen.push(
						context.messages
							.filter((message) => message.role === "user")
							.map((message) => message.content),
					);
					return { type: "text", text: "已合并处理两条追问。" };
				},
			]),
		});

		queueFollowUp(batchAgent, "追问一");
		queueFollowUp(batchAgent, "追问二");
		await batchAgent.prompt("初始问题");
		expect(batchSeen).toEqual([["初始问题"], ["初始问题", "追问一", "追问二"]]);
	});

	it.skip("continue() 支持队尾为 user 原样续跑与队尾为 assistant 时消费队列，队列为空则抛错", async () => {
		const agent = new Agent({
			initialState: {
				model: TEST_MODEL,
				messages: [{ role: "user", content: "恢复的未完成提问", timestamp: 1 }],
			},
			streamFn: createScriptedStreamFn([
				{ type: "text", text: "已续跑并回答恢复的提问。" },
				{ type: "text", text: "已消费空闲期间排入的追问。" },
			]),
		});

		// 1. 队尾为 user：continue() 直接原样续发，不重复追加用户消息。
		await agent.continue();
		expect(agent.state.messages.map((message) => message.role)).toEqual([
			"user",
			"assistant",
		]);

		// 2. 队尾为 assistant 且双队列皆空：continue() 必须抛错。
		await expect(agent.continue()).rejects.toThrow(
			"Cannot continue from message role: assistant",
		);

		// 3. 队尾为 assistant 但 followUp 队列非空：continue() 取出队列继续新一轮。
		queueFollowUp(agent, "补充一条后续问题");
		expect(agent.hasQueuedMessages()).toBe(true);
		await agent.continue();
		expect(agent.hasQueuedMessages()).toBe(false);
		expect(agent.state.messages.map((message) => message.role)).toEqual([
			"user",
			"assistant",
			"user",
			"assistant",
		]);
	});
});
