import {
	stripTerminalSequences,
	TuiAltScreen,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { MemoryTerminal } from "../shared/virtual-terminal.ts";
import { buildTranscriptLayout } from "./layout.ts";

/** 等待一帧（官方 TUI 内置约 16ms 帧率节流），让合并后的 `requestRender()` 完成输出。 */
async function flushRender(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 25));
}

describe("pi-tui 备用屏渲染、VStack 与 ScrollView 视口布局", () => {
	it.skip("组装顶部固定标题、中间 ScrollView 消息区与底部单行截断状态栏，并在窄屏下不超出终端宽度", async () => {
		const terminal = new MemoryTerminal(40, 12);
		const tui = new TuiAltScreen(terminal);

		const layout = buildTranscriptLayout(tui, {
			title: "nano-pi · 库存助手",
			initialStatus: "状态：空闲 · 这是一段非常长用于测试单行截断的状态栏文案",
		});

		tui.start();
		try {
			layout.appendMessage("user", "查一下 KB-75 的库存");
			layout.appendToolCard("lookup_stock", "KB-75 -> 12 件");
			layout.appendMessage("assistant", "KB-75 当前库存为 12 件。");
			await flushRender();

			const lines = tui.getScreenLines();
			const plainLines = lines.map((line) => stripTerminalSequences(line));
			const joined = plainLines.join("\n");

			// 备用屏视口恰好填满终端的 12 行：第 1 行是固定标题，最后 1 行是单行截断状态栏。
			expect(lines).toHaveLength(12);
			expect(plainLines[0]).toContain("nano-pi · 库存助手");
			expect(joined).toContain("[User] 查一下 KB-75 的库存");
			expect(joined).toContain("[Tool] lookup_stock: KB-75 -> 12 件");
			expect(joined).toContain("[Assistant] KB-75 当前库存为 12 件。");

			// 每行可见宽度都不应超过传入的终端宽度 40。
			for (const line of lines) {
				expect(visibleWidth(line)).toBeLessThanOrEqual(40);
			}
			// 底部状态栏固定在视口最后一行，并被单行截断带有省略号。
			expect(plainLines[plainLines.length - 1]).toContain("...");
		} finally {
			tui.stop();
		}
	});

	it.skip("备用屏进入 \\x1b[?1049h 且流式更新助手文本时仅对变化行做视口差分输出", async () => {
		const terminal = new MemoryTerminal(60, 14);
		const tui = new TuiAltScreen(terminal);

		const layout = buildTranscriptLayout(tui, {
			title: "nano-pi · 备用屏差分验证",
			initialStatus: "状态：生成中",
		});

		tui.start();
		try {
			layout.appendMessage("user", "介绍一下白茶");
			layout.appendToolCard("lookup_tea", "白茶：微发酵茶");
			layout.appendMessage("assistant", "白茶");
			await flushRender();

			// 确认已进入备用屏幕缓冲区（CSI ?1049h）。
			expect(terminal.writes.join("")).toContain("\x1b[?1049h");
			const writesAfterFirstRender = terminal.writes.length;
			expect(terminal.plainOutput()).toContain("nano-pi · 备用屏差分验证");

			// 仅更新助手文本，触发第二次视口内差分渲染。
			layout.updateAssistantText("白茶是不炒不揉的微发酵茶。");
			await flushRender();

			expect(terminal.writes.length).toBeGreaterThan(writesAfterFirstRender);
			const diffOutput = terminal.plainOutput(writesAfterFirstRender);
			// 差分输出包含更新后的助手行，不会重复输出未变化的标题与工具卡片。
			expect(diffOutput).toContain("白茶是不炒不揉的微发酵茶。");
			expect(diffOutput).not.toContain("nano-pi · 备用屏差分验证");
			expect(diffOutput).not.toContain("lookup_tea");
		} finally {
			tui.stop();
		}
	});
});
