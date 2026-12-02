import {
	stripTerminalSequences,
	TuiAltScreen,
	visibleWidth,
} from "nano-pi-tui";
import { describe, expect, it } from "vitest";
import { MemoryTerminal } from "../shared/virtual-terminal.ts";
import { buildTranscriptLayout } from "./layout.ts";

/** 等待一帧（约 16ms 帧率节流），让合并后的 `requestRender()` 完成输出。 */
async function flushRender(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 25));
}

describe("nano-pi-tui 备用屏渲染、VStack 与 ScrollView 视口布局", () => {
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

			for (const line of lines) {
				expect(visibleWidth(line)).toBeLessThanOrEqual(40);
			}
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

			const initialRaw = terminal.writes.join("");
			// \x1b[?1049h：切入备用屏幕缓冲区；\x1b[?2026h：开启 CSI 2026 同步输出。
			expect(initialRaw).toContain("\x1b[?1049h");
			expect(initialRaw).toContain("\x1b[?2026h");
			const writesAfterFirstRender = terminal.writes.length;
			expect(terminal.plainOutput()).toContain("nano-pi · 备用屏差分验证");

			// 仅更新助手文本，触发第二次视口内差分渲染。
			layout.updateAssistantText("白茶是不炒不揉的微发酵茶。");
			await flushRender();

			expect(terminal.writes.length).toBeGreaterThan(writesAfterFirstRender);
			const diffOutput = terminal.plainOutput(writesAfterFirstRender);
			expect(diffOutput).toContain("白茶是不炒不揉的微发酵茶。");
			expect(diffOutput).not.toContain("nano-pi · 备用屏差分验证");
			expect(diffOutput).not.toContain("lookup_tea");
		} finally {
			tui.stop();
		}
	});

	it.skip("ScrollView 在内容超出视口时自动贴底并绘制滚动条，向上滚动脱离贴底、回底后恢复跟随", async () => {
		const terminal = new MemoryTerminal(44, 10);
		const tui = new TuiAltScreen(terminal);

		const layout = buildTranscriptLayout(tui, {
			title: "nano-pi · ScrollView 滚动验证",
			initialStatus: "状态：空闲",
		});

		tui.start();
		try {
			for (let i = 1; i <= 20; i += 1) {
				layout.appendMessage("user", `第 ${i} 条历史消息`);
			}
			await flushRender();

			// 自动贴底：可见区域包含第 20 条消息，不含第 1 条，且最右列出现滚动条滑块。
			const atBottom = tui.getScreenLines().join("\n");
			expect(layout.scrollView.isFollowingEnd).toBe(true);
			expect(atBottom).toContain("第 20 条历史消息");
			expect(atBottom).not.toContain("第 1 条历史消息");
			expect(atBottom).toContain("┃");

			// 向上回滚 15 行：脱离贴底，看到更早的消息。
			layout.scrollView.scrollBy(-15);
			await flushRender();
			const scrolledUp = tui.getScreenLines().join("\n");
			expect(layout.scrollView.isFollowingEnd).toBe(false);
			expect(scrolledUp).toContain("第 1 条历史消息");
			expect(scrolledUp).not.toContain("第 20 条历史消息");

			// 滚回底部并再追加新消息，应恢复自动跟随底部。
			layout.scrollView.scrollToEnd();
			layout.appendMessage("assistant", "第 21 条最新回复");
			await flushRender();
			const backToBottom = tui.getScreenLines().join("\n");
			expect(layout.scrollView.isFollowingEnd).toBe(true);
			expect(backToBottom).toContain("第 21 条最新回复");
		} finally {
			tui.stop();
		}
	});
});
