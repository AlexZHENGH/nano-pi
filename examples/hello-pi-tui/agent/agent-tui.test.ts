import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { obj, str } from "@earendil-works/pi-schema";
import { stripTerminalSequences, TuiAltScreen } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { MemoryTerminal } from "../shared/virtual-terminal.ts";
import { createAgentTui } from "./agent-tui.ts";

const StockArgs = obj({
	sku: str({ description: "商品编号" }),
});

/** 等待一帧，让 `TuiAltScreen` 完成节流后的视口渲染。 */
async function flushRender(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 25));
}

/** 读取当前备用屏视口纯文本快照，便于断言界面状态。 */
function screenText(tui: TuiAltScreen): string {
	return tui
		.getScreenLines()
		.map((line) => stripTerminalSequences(line))
		.join("\n");
}

describe("pi-tui 组装最简 Agent TUI", () => {
	it.skip("流式输出助手文本并原地更新工具执行卡片，完成后卸载 Loader", async () => {
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(
				fauxToolCall("lookup_stock", { sku: "KB-75" }, { id: "call-1" }),
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("KB-75 当前库存为 12 件。"),
		]);
		const models = createModels();
		models.setProvider(faux.provider);

		const stockTool: AgentTool<typeof StockArgs> = {
			name: "lookup_stock",
			label: "查询库存",
			description: "按 SKU 查询库存",
			parameters: StockArgs,
			execute: async (_toolCallId, params, _signal, onUpdate) => {
				onUpdate?.({
					content: [{ type: "text", text: `正在查询 ${params.sku}...` }],
					details: { sku: params.sku },
				});
				return {
					content: [{ type: "text", text: `${params.sku} -> 12 件` }],
					details: { sku: params.sku, quantity: 12 },
				};
			},
		};

		const agent = new Agent({
			initialState: {
				model: faux.getModel(),
				tools: [stockTool],
			},
			streamFn: models.streamSimple.bind(models),
		});

		const terminal = new MemoryTerminal(70, 18);
		const tui = new TuiAltScreen(terminal);
		const app = createAgentTui(tui, agent, { title: "nano-pi · 库存 Agent" });

		tui.start();
		try {
			for (const ch of "查一下 KB-75") {
				terminal.sendInput(ch);
			}
			terminal.sendInput("\r");

			await agent.waitForIdle();
			await flushRender();

			const snapshot = screenText(tui);
			expect(snapshot).toContain("nano-pi · 库存 Agent");
			expect(snapshot).toContain("[User] 查一下 KB-75");
			expect(snapshot).toContain("[Tool] lookup_stock: KB-75 -> 12 件");
			// 工具卡片已原地更新为最终结果，不再残留“执行中...”。
			expect(snapshot).not.toContain("执行中...");
			expect(snapshot).toContain("[Assistant] KB-75 当前库存为 12 件。");
			expect(app.loaderSlot.children).toHaveLength(0);
		} finally {
			app.dispose();
			tui.stop();
		}
	});

	it.skip("运行期按 Escape 调用 agent.abort() 中止当前工具与回复，并恢复空闲状态", async () => {
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(
				fauxToolCall("lookup_stock", { sku: "KB-75" }, { id: "call-abort" }),
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("这条回复不应在中止后出现。"),
		]);
		const models = createModels();
		models.setProvider(faux.provider);

		let notifyToolStarted: (() => void) | undefined;
		const toolStarted = new Promise<void>((resolve) => {
			notifyToolStarted = resolve;
		});

		const slowTool: AgentTool<typeof StockArgs> = {
			name: "lookup_stock",
			label: "查询库存",
			description: "带延迟的可中止库存查询",
			parameters: StockArgs,
			execute: async (_toolCallId, _params, signal) => {
				notifyToolStarted?.();
				await new Promise<void>((resolve, reject) => {
					const timer = setTimeout(resolve, 2000);
					signal?.addEventListener(
						"abort",
						() => {
							clearTimeout(timer);
							reject(new Error("用户已中止"));
						},
						{ once: true },
					);
				});
				return {
					content: [{ type: "text", text: "12 件" }],
					details: {},
				};
			},
		};

		const agent = new Agent({
			initialState: {
				model: faux.getModel(),
				tools: [slowTool],
			},
			streamFn: models.streamSimple.bind(models),
		});

		const terminal = new MemoryTerminal(70, 18);
		const tui = new TuiAltScreen(terminal);
		const app = createAgentTui(tui, agent);

		tui.start();
		try {
			terminal.sendInput("查");
			terminal.sendInput("\r");

			await toolStarted;
			expect(agent.state.isStreaming).toBe(true);
			expect(app.loaderSlot.children).toHaveLength(1);

			// 运行期发送 Escape（\x1b）应立即触发 agent.abort()。
			terminal.sendInput("\x1b");
			await agent.waitForIdle();
			await flushRender();

			const snapshot = screenText(tui);
			expect(snapshot).toContain("[System] 已请求中止当前回复");
			expect(agent.state.isStreaming).toBe(false);
			expect(app.loaderSlot.children).toHaveLength(0);
		} finally {
			app.dispose();
			tui.stop();
		}
	});

	it.skip("运行期继续输入并按 Enter 触发 agent.steer() 引导，按 Ctrl+C 优雅退出", async () => {
		const seenSteerTexts: string[] = [];
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(
				fauxToolCall("lookup_stock", { sku: "KB-75" }, { id: "call-steer" }),
				{ stopReason: "toolUse" },
			),
			(context) => {
				for (const msg of context.messages) {
					if (msg.role === "user" && typeof msg.content === "string") {
						seenSteerTexts.push(msg.content);
					}
				}
				return fauxAssistantMessage("收到引导，已改为查询 MOUSE-02。");
			},
		]);
		const models = createModels();
		models.setProvider(faux.provider);

		let releaseTool: (() => void) | undefined;
		let notifyToolStarted: (() => void) | undefined;
		const toolStarted = new Promise<void>((resolve) => {
			notifyToolStarted = resolve;
		});

		const gatedTool: AgentTool<typeof StockArgs> = {
			name: "lookup_stock",
			label: "查询库存",
			description: "受控放行的库存查询",
			parameters: StockArgs,
			execute: async (_toolCallId, params) => {
				notifyToolStarted?.();
				await new Promise<void>((resolve) => {
					releaseTool = resolve;
				});
				return {
					content: [{ type: "text", text: `${params.sku} -> 12 件` }],
					details: {},
				};
			},
		};

		const agent = new Agent({
			initialState: {
				model: faux.getModel(),
				tools: [gatedTool],
			},
			streamFn: models.streamSimple.bind(models),
		});

		let exited = 0;
		const terminal = new MemoryTerminal(70, 18);
		const tui = new TuiAltScreen(terminal);
		const app = createAgentTui(tui, agent, {
			onExit: () => {
				exited += 1;
			},
		});

		tui.start();
		try {
			terminal.sendInput("查 KB-75");
			terminal.sendInput("\r");

			await toolStarted;
			expect(agent.state.isStreaming).toBe(true);

			// 运行期输入引导内容并按 Enter，应走 agent.steer() 并在界面标注 [Steer]。
			for (const ch of "改查 MOUSE-02") {
				terminal.sendInput(ch);
			}
			terminal.sendInput("\r");
			await flushRender();

			expect(screenText(tui)).toContain("[Steer] 改查 MOUSE-02");

			// 放行工具，等待 Agent 消化 steering 消息完成本轮回复。
			releaseTool?.();
			await agent.waitForIdle();
			await flushRender();

			expect(seenSteerTexts).toContain("改查 MOUSE-02");
			expect(screenText(tui)).toContain(
				"[Assistant] 收到引导，已改为查询 MOUSE-02。",
			);

			// 按 Ctrl+C 应停止 TUI 并触发 onExit。
			terminal.sendInput("\x03");
			expect(exited).toBe(1);
			expect(terminal.started).toBe(false);
		} finally {
			app.dispose();
		}
	});
});
