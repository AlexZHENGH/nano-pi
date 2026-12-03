import type { StreamFn } from "nano-pi-agent-core";
import { createAssistantMessageEventStream } from "nano-pi-ai";
import {
	createAgentSession,
	createInteractiveTui,
	DefaultResourceLoader,
	SessionManager,
	SettingsManager,
} from "nano-pi-coding-agent";
import { type Terminal, TuiAltScreen } from "nano-pi-tui";
import { describe, expect, it } from "vitest";
import safetyGuardExtension from "../extensions/safety-guard.ts";
import sessionBannerExtension from "../extensions/session-banner.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import {
	createScriptedStream,
	createTestModel,
	makeAssistantMessage,
} from "../shared/scripted-stream.ts";

/** 离线测试用虚拟终端：记录每次输出并允许手动注入按键输入。 */
class MemoryTerminal implements Terminal {
	public readonly writes: string[] = [];
	public readonly columns: number;
	public readonly rows: number;
	private onInput?: (data: string) => void;

	constructor(columns = 100, rows = 24) {
		this.columns = columns;
		this.rows = rows;
	}

	start(onInput: (data: string) => void): void {
		this.onInput = onInput;
	}

	stop(): void {
		this.onInput = undefined;
	}

	write(data: string): void {
		this.writes.push(data);
	}

	hideCursor(): void {}

	showCursor(): void {}

	sendInput(data: string): void {
		this.onInput?.(data);
	}

	/** 返回虚拟终端组件树当前渲染出的纯文本内容。 */
	renderRootText(
		tui: TuiAltScreen,
		root: { render(w: number): string[] },
	): string {
		void tui;
		return root.render(this.columns).join("\n");
	}
}

describe("nano-pi-coding-agent 交互式终端界面（interactive 模式）", () => {
	it.skip("扩展 ctx.ui 与工具卡片：渲染状态栏与通知，执行自定义工具并展示被守卫拦截的错误卡片", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const settingsManager = SettingsManager.inMemory();
			const resourceLoader = new DefaultResourceLoader({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				settingsManager,
				extensionFactories: [safetyGuardExtension, sessionBannerExtension],
			});
			await resourceLoader.reload();

			const scripted = createScriptedStream([
				makeAssistantMessage(
					[
						{
							type: "toolCall",
							id: "call_stats",
							name: "project_stats",
							arguments: {},
						},
						{
							type: "toolCall",
							id: "call_rm",
							name: "bash",
							arguments: { command: "rm -rf /tmp/demo" },
						},
					],
					"toolUse",
				),
				makeAssistantMessage([
					{ type: "text", text: "已完成目录检查，危险命令已被拦截。" },
				]),
			]);

			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: scripted.streamFn,
				settingsManager,
				resourceLoader,
			});

			const terminal = new MemoryTerminal();
			const tui = new TuiAltScreen(terminal);
			const app = createInteractiveTui(tui, session);
			tui.start();
			try {
				await session.bindExtensions({ uiContext: app.uiContext });
				// 绑定扩展后，顶部应渲染 ANSI π 图标，状态栏与消息区应渲染 sessionBannerExtension 的状态与通知。
				const afterBind = terminal.renderRootText(tui, app.root);
				expect(afterBind).toContain("▄▄▄▄▄");
				expect(afterBind).toContain("nano-pi 守卫已启用");
				expect(afterBind).toContain("[info] 欢迎进入 nano-pi 会话");

				await app.submitLine("检查项目并验证安全守卫");
				const afterTurn = terminal.renderRootText(tui, app.root);
				expect(afterTurn).toContain("✓ project_stats:");
				expect(afterTurn).toContain("✗ bash:");
				expect(afterTurn).toContain("已完成目录检查，危险命令已被拦截。");
			} finally {
				app.dispose();
				tui.stop();
				session.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("斜杠命令：支持 /tree 查看与切分支，以及 /compact 上下文压缩", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const settingsManager = SettingsManager.inMemory({
				compaction: {
					enabled: true,
					reserveTokens: 1,
					keepRecentTokens: 6,
				},
			});
			const sessionManager = SessionManager.inMemory(workspace.cwd);
			const scripted = createScriptedStream([
				makeAssistantMessage([{ type: "text", text: "首轮代号 ALPHA-1。" }]),
				makeAssistantMessage([{ type: "text", text: "主线选择了 Redis。" }]),
				// /compact 摘要响应。
				makeAssistantMessage([
					{ type: "text", text: "## Goal\n维护 ALPHA-1 项目。" },
				]),
			]);

			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: scripted.streamFn,
				settingsManager,
				sessionManager,
			});

			const terminal = new MemoryTerminal();
			const tui = new TuiAltScreen(terminal);
			const app = createInteractiveTui(tui, session);
			tui.start();
			try {
				await app.submitLine("第一轮：记住代号 ALPHA-1");
				const turn1Leaf = session.sessionManager.getLeafId();
				if (!turn1Leaf) throw new Error("缺少首轮 leafId");

				await app.submitLine("第二轮：我们用 Redis");
				expect(session.messages).toHaveLength(4);

				// 1. /tree 无参打印完整会话树并标出当前叶节点。
				await app.submitLine("/tree");
				const treeScreen = terminal.renderRootText(tui, app.root);
				expect(treeScreen).toContain(turn1Leaf);

				// 2. /tree <turn1Leaf> 切回第一轮叶节点并同步重建 session.messages。
				await app.submitLine(`/tree ${turn1Leaf}`);
				expect(session.sessionManager.getLeafId()).toBe(turn1Leaf);
				expect(session.messages).toHaveLength(2);
				expect(terminal.renderRootText(tui, app.root)).toContain(
					`已切换到分支节点 ${turn1Leaf}`,
				);

				// 3. 切回两轮都有的场景后验证 /compact 命令。
				session.sessionManager.appendMessage({
					role: "user",
					content: "第三轮：保留最后一条提问与回复即可",
					timestamp: Date.now(),
				});
				session.sessionManager.appendMessage(
					makeAssistantMessage([
						{ type: "text", text: "好的，已记录第三轮。" },
					]),
				);
				await app.submitLine("/compact 保留代号");
				expect(terminal.renderRootText(tui, app.root)).toContain(
					"上下文压缩完成",
				);
			} finally {
				app.dispose();
				tui.stop();
				session.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("快捷键与退出：Escape 中止运行中的响应，/quit 直接退出，Ctrl+C 需先清输入或双击确认", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			let abortedSeen = false;
			const hangingStreamFn: StreamFn = (_model, _context, options) => {
				const stream = createAssistantMessageEventStream();
				options?.signal?.addEventListener("abort", () => {
					abortedSeen = true;
					const aborted = makeAssistantMessage([], "aborted");
					stream.push({ type: "done", reason: "stop", message: aborted });
					stream.end();
				});
				return stream;
			};

			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: hangingStreamFn,
			});

			const terminal = new MemoryTerminal();
			const tui = new TuiAltScreen(terminal);
			let exitCount = 0;
			const app = createInteractiveTui(tui, session, {
				onExit() {
					exitCount++;
				},
			});
			tui.start();
			try {
				// 发起一个挂起的流式请求，按 Escape 中止。
				const pending = app.submitLine("帮我分析整个仓库");
				await new Promise((r) => setTimeout(r, 15));
				terminal.sendInput("\x1b");
				await pending;
				expect(abortedSeen).toBe(true);

				// 1. 输入框非空时按 Ctrl+C 只清空输入，不退出。
				app.input.setValue("草稿文本");
				terminal.sendInput("\x03");
				expect(app.input.getValue()).toBe("");
				expect(exitCount).toBe(0);

				// 2. 输入框为空时首次按 Ctrl+C 提示再次确认，不退出；紧接着再按一次才退出。
				terminal.sendInput("\x03");
				expect(exitCount).toBe(0);
				expect(terminal.renderRootText(tui, app.root)).toContain(
					"再按一次 Ctrl+C 或输入 /quit 退出",
				);
				terminal.sendInput("\x03");
				expect(exitCount).toBe(1);

				// 3. /quit 直接触发退出回调。
				await app.submitLine("/quit");
				expect(exitCount).toBe(2);
			} finally {
				app.dispose();
				tui.stop();
				session.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});
});
