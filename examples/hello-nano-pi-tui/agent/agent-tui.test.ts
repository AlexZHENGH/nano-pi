import { Agent, type AgentTool, type StreamFn } from "nano-pi-agent-core";
import {
	type AssistantMessage,
	type Context,
	createAssistantMessageEventStream,
	type Model,
	type ToolCall,
} from "nano-pi-ai";
import { obj, str } from "nano-pi-schema";
import {
	parseSgrWheel,
	stripTerminalSequences,
	Text,
	TuiAltScreen,
} from "nano-pi-tui";
import { describe, expect, it } from "vitest";
import { MemoryTerminal } from "../shared/virtual-terminal.ts";
import { createAgentTui } from "./agent-tui.ts";

const TEST_MODEL: Model = {
	id: "mock-tui-agent",
	name: "mock-tui-agent",
	provider: "mock",
	api: "openai-completions",
	baseUrl: "https://example.invalid/v1",
};

const StockArgs = obj({
	sku: str({ description: "商品编号" }),
});

type ScriptTurn =
	| { type: "toolCalls"; calls: ToolCall[] }
	| { type: "text"; text: string }
	| ((
			context: Context,
	  ) =>
			| { type: "toolCalls"; calls: ToolCall[] }
			| { type: "text"; text: string });

/** 构造用于离线端到端验收的脚本化 `nano-pi-agent-core` `StreamFn`。 */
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
					partial: { ...finalMessage, content: [{ type: "text", text: "" }] },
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
			stream.push({
				type: "start",
				partial: { ...finalMessage, content: [] },
			});
			stream.push({ type: "done", reason: "toolUse", message: finalMessage });
		})();

		return stream;
	};
}

/** 等待一帧，让 `TuiAltScreen` 完成节流后的视口渲染。 */
async function flushRender(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 25));
}

/** 读取当前备用屏视口纯文本快照。 */
function screenText(tui: TuiAltScreen): string {
	return tui
		.getScreenLines()
		.map((line) => stripTerminalSequences(line))
		.join("\n");
}

describe("nano-pi-tui SGR 鼠标滚轮、窗口缩放与全自研 Agent TUI 联调", () => {
	it.skip("parseSgrWheel 解析 SGR 滚轮与粘包，TuiAltScreen 启停鼠标追踪、响应滚轮并消费非滚轮点击，支持 resize 重排", async () => {
		// \x1b[<64;10;5M：SGR 滚轮向上；\x1b[<65;10;5M：SGR 滚轮向下；支持粘包累计。
		expect(parseSgrWheel("\x1b[<64;10;5M")).toBe(-1);
		expect(parseSgrWheel("\x1b[<65;10;5M")).toBe(1);
		expect(parseSgrWheel("\x1b[<64;1;1M\x1b[<64;1;1M")).toBe(-2);
		expect(parseSgrWheel("\x1b[<0;10;5M")).toBe(0);

		const agent = new Agent({
			initialState: { model: TEST_MODEL, tools: [] },
			streamFn: createScriptedStreamFn([]),
		});
		const terminal = new MemoryTerminal(60, 10);
		const tui = new TuiAltScreen(terminal, { wheelScrollLines: 4 });
		const app = createAgentTui(tui, agent);

		tui.start();
		try {
			// 启动时应发送 \x1b[?1000h\x1b[?1006h 开启 SGR 鼠标追踪。
			const startedRaw = terminal.writes.join("");
			expect(startedRaw).toContain("\x1b[?1000h\x1b[?1006h");

			for (let i = 1; i <= 18; i += 1) {
				app.messages.addChild(new Text(`[History] 第 ${i} 条`, 0, 0));
			}
			tui.requestRender();
			await flushRender();
			expect(app.scrollView.isFollowingEnd).toBe(true);

			// 发送 SGR 滚轮向上序列，应向上滚动并脱离贴底。
			terminal.sendInput("\x1b[<64;20;4M");
			await flushRender();
			expect(app.scrollView.isFollowingEnd).toBe(false);

			// 发送左键点击序列（btn=0），应被消费而不写入输入框。
			terminal.sendInput("\x1b[<0;10;5M");
			expect(app.input.getValue()).toBe("");

			// 模拟窗口缩放至 50x14，视口帧高度应随之更新为 14 行。
			terminal.resize(50, 14);
			await flushRender();
			expect(tui.getScreenLines()).toHaveLength(14);
		} finally {
			app.dispose();
			tui.stop();
		}

		// 退出时应发送 \x1b[?1006l\x1b[?1000l 关闭 SGR 鼠标追踪。
		expect(terminal.writes.join("")).toContain("\x1b[?1006l\x1b[?1000l");
	});

	it.skip("全自研栈端到端：流式输出助手文本、原地刷新工具卡片并在完成后卸载 Loader", async () => {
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
			initialState: { model: TEST_MODEL, tools: [stockTool] },
			streamFn: createScriptedStreamFn([
				{
					type: "toolCalls",
					calls: [
						{
							type: "toolCall",
							id: "call-1",
							name: "lookup_stock",
							arguments: { sku: "KB-75" },
						},
					],
				},
				{ type: "text", text: "KB-75 当前库存为 12 件。" },
			]),
		});

		const terminal = new MemoryTerminal(70, 18);
		const tui = new TuiAltScreen(terminal);
		const app = createAgentTui(tui, agent, {
			title: "nano-pi · 全自研库存 Agent",
		});

		tui.start();
		try {
			for (const ch of "查一下 KB-75") {
				terminal.sendInput(ch);
			}
			terminal.sendInput("\r");

			await agent.waitForIdle();
			await flushRender();

			const snapshot = screenText(tui);
			expect(snapshot).toContain("nano-pi · 全自研库存 Agent");
			expect(snapshot).toContain("[User] 查一下 KB-75");
			expect(snapshot).toContain("[Tool] lookup_stock: KB-75 -> 12 件");
			expect(snapshot).not.toContain("执行中...");
			expect(snapshot).toContain("[Assistant] KB-75 当前库存为 12 件。");
			expect(app.loaderSlot.children).toHaveLength(0);
		} finally {
			app.dispose();
			tui.stop();
		}
	});

	it.skip("全自研栈运行期按 Escape 中止工具，按 Enter 触发 steer 引导，按 Ctrl+C 优雅退出", async () => {
		const seenSteerTexts: string[] = [];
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
			initialState: { model: TEST_MODEL, tools: [gatedTool] },
			streamFn: createScriptedStreamFn([
				{
					type: "toolCalls",
					calls: [
						{
							type: "toolCall",
							id: "call-steer",
							name: "lookup_stock",
							arguments: { sku: "KB-75" },
						},
					],
				},
				(context) => {
					for (const msg of context.messages) {
						if (msg.role === "user" && typeof msg.content === "string") {
							seenSteerTexts.push(msg.content);
						}
					}
					return { type: "text", text: "收到引导，已改为查询 MOUSE-02。" };
				},
			]),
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
			for (const ch of "查 KB-75") {
				terminal.sendInput(ch);
			}
			terminal.sendInput("\r");

			await toolStarted;
			expect(agent.state.isStreaming).toBe(true);

			for (const ch of "改查 MOUSE-02") {
				terminal.sendInput(ch);
			}
			terminal.sendInput("\r");
			await flushRender();
			expect(screenText(tui)).toContain("[Steer] 改查 MOUSE-02");

			releaseTool?.();
			await agent.waitForIdle();
			await flushRender();

			expect(seenSteerTexts).toContain("改查 MOUSE-02");
			expect(screenText(tui)).toContain(
				"[Assistant] 收到引导，已改为查询 MOUSE-02。",
			);

			// \x03：Ctrl+C 优雅停止 TUI 并触发 onExit。
			terminal.sendInput("\x03");
			expect(exited).toBe(1);
			expect(terminal.started).toBe(false);
		} finally {
			app.dispose();
		}
	});
});
