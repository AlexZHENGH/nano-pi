import { stripTerminalSequences, Text, TuiAltScreen } from "nano-pi-tui";
import { describe, expect, it } from "vitest";
import { MemoryTerminal } from "../shared/virtual-terminal.ts";
import { createInteractivePrompt } from "./input.ts";

/** 等待一帧，让 `TuiAltScreen` 完成节流后的渲染。 */
async function flushRender(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 25));
}

describe("nano-pi-tui 按键解析、焦点分发、Input 与 Loader", () => {
	it.skip("焦点组件 Input 接收模拟按键流并触发 onSubmit，运行期间挂载 Loader、完成后卸载并显示回复", async () => {
		const terminal = new MemoryTerminal(60, 20);
		const tui = new TuiAltScreen(terminal);
		const submitted: string[] = [];
		let finishTask: ((reply: string) => void) | undefined;

		const app = createInteractivePrompt(tui, {
			onSubmit: (text, done) => {
				submitted.push(text);
				finishTask = done;
			},
		});

		tui.start();
		try {
			// 通过虚拟终端逐字符注入 "hi" 并按 Enter（\r 回车字节）。
			terminal.sendInput("h");
			terminal.sendInput("i");
			terminal.sendInput("\r");
			await flushRender();

			expect(submitted).toEqual(["hi"]);
			expect(app.isBusy()).toBe(true);
			expect(app.loaderSlot.children).toHaveLength(1);
			expect(app.input.getValue()).toBe("");

			const busySnapshot = tui
				.getScreenLines()
				.map((line) => stripTerminalSequences(line))
				.join("\n");
			expect(busySnapshot).toContain("[User] hi");
			expect(busySnapshot).toContain("处理中...");

			finishTask?.("你好，已收到 hi。");
			await flushRender();

			expect(app.isBusy()).toBe(false);
			expect(app.loaderSlot.children).toHaveLength(0);
			const doneSnapshot = tui
				.getScreenLines()
				.map((line) => stripTerminalSequences(line))
				.join("\n");
			expect(doneSnapshot).toContain("[Assistant] 你好，已收到 hi。");
		} finally {
			app.dispose();
			tui.stop();
		}
	});

	it.skip("全局拦截 Escape 取消运行中的任务，拦截 Ctrl+C 优雅停止 TUI", async () => {
		const terminal = new MemoryTerminal(60, 20);
		const tui = new TuiAltScreen(terminal);
		let cancelled = 0;
		let exited = 0;
		let staleDone: ((reply: string) => void) | undefined;

		const app = createInteractivePrompt(tui, {
			onSubmit: (_text, done) => {
				staleDone = done;
			},
			onCancel: () => {
				cancelled += 1;
			},
			onExit: () => {
				exited += 1;
			},
		});

		tui.start();
		try {
			terminal.sendInput("a");
			terminal.sendInput("\r");
			expect(app.isBusy()).toBe(true);

			// \x1b：单字节 ESC（Escape 键），运行中应触发取消。
			terminal.sendInput("\x1b");
			await flushRender();

			expect(cancelled).toBe(1);
			expect(app.isBusy()).toBe(false);
			expect(app.loaderSlot.children).toHaveLength(0);

			staleDone?.("过期回复");
			await flushRender();
			const afterCancel = tui
				.getScreenLines()
				.map((line) => stripTerminalSequences(line))
				.join("\n");
			expect(afterCancel).toContain("[System] 已取消当前任务");
			expect(afterCancel).not.toContain("过期回复");

			// \x03：Ctrl+C（ASCII ETX），应触发 onExit 并停止 TUI。
			terminal.sendInput("\x03");
			expect(exited).toBe(1);
			expect(terminal.started).toBe(false);
		} finally {
			app.dispose();
		}
	});

	it.skip("支持光标左右移动、Backspace 编辑与 PageUp / PageDown 视口翻页", async () => {
		const terminal = new MemoryTerminal(60, 10);
		const tui = new TuiAltScreen(terminal);
		const submitted: string[] = [];

		const app = createInteractivePrompt(tui, {
			onSubmit: (text, done) => {
				submitted.push(text);
				done("ok");
			},
		});

		tui.start();
		try {
			// 先填充 15 条历史消息使 ScrollView 超出视口。
			for (let i = 1; i <= 15; i += 1) {
				app.messages.addChild(new Text(`[History] 第 ${i} 条`, 0, 0));
			}
			tui.requestRender();
			await flushRender();
			expect(app.scrollView.isFollowingEnd).toBe(true);

			// \x1b[5~（CSI 5~）：PageUp 向上翻页，应脱离贴底。
			terminal.sendInput("\x1b[5~");
			await flushRender();
			expect(app.scrollView.isFollowingEnd).toBe(false);

			// \x1b[6~（CSI 6~）：PageDown 向下翻回底部，恢复贴底跟随。
			terminal.sendInput("\x1b[6~");
			await flushRender();
			expect(app.scrollView.isFollowingEnd).toBe(true);

			// 测试单行编辑：输入 "abxd" → 左移 1 格（\x1b[D）→ Backspace（\x7f）删掉 "x" → 插入 "c" → Enter。
			for (const ch of "abxd") {
				terminal.sendInput(ch);
			}
			terminal.sendInput("\x1b[D"); // CSI D：方向左键
			terminal.sendInput("\x7f"); // DEL：Backspace 删除光标前字符 "x"
			terminal.sendInput("c");
			terminal.sendInput("\r");
			await flushRender();

			expect(submitted).toEqual(["abcd"]);
		} finally {
			app.dispose();
			tui.stop();
		}
	});
});
