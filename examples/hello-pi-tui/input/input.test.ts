import { stripTerminalSequences, TuiAltScreen } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { MemoryTerminal } from "../shared/virtual-terminal.ts";
import { createInteractivePrompt } from "./input.ts";

/** 等待一帧，让 `TuiAltScreen` 完成节流后的渲染。 */
async function flushRender(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 25));
}

describe("pi-tui 焦点、Input、Loader 与全局快捷键", () => {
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
			// 通过虚拟终端逐字符注入 "hi" 并按 Enter（\r）。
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

			// 异步任务完成：卸载 Loader 并显示回复。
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

			// 运行中发送 Escape（\x1b）应立即取消任务并卸载 Loader。
			terminal.sendInput("\x1b");
			await flushRender();

			expect(cancelled).toBe(1);
			expect(app.isBusy()).toBe(false);
			expect(app.loaderSlot.children).toHaveLength(0);

			// 取消之后旧任务再调用 done() 也不应写入过期回复。
			staleDone?.("过期回复");
			await flushRender();
			const afterCancel = tui
				.getScreenLines()
				.map((line) => stripTerminalSequences(line))
				.join("\n");
			expect(afterCancel).toContain("[System] 已取消当前任务");
			expect(afterCancel).not.toContain("过期回复");

			// 发送 Ctrl+C（\x03）应触发 onExit 并停止 TUI。
			terminal.sendInput("\x03");
			expect(exited).toBe(1);
			expect(terminal.started).toBe(false);
		} finally {
			app.dispose();
		}
	});
});
