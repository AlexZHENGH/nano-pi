import { stripVTControlCharacters } from "node:util";
import type { Terminal } from "nano-pi-tui";

/**
 * 内存虚拟终端（用于离线自动化测试）：
 * 实现 `nano-pi-tui` 的 `Terminal` 接口，记录所有写入的 ANSI 字节流，并支持主动向 TUI 注入按键与尺寸变化。
 */
export class MemoryTerminal implements Terminal {
	columns: number;
	rows: number;
	readonly writes: string[] = [];
	started = false;
	private onInput?: (data: string) => void;
	private onResize?: () => void;

	constructor(columns = 60, rows = 16) {
		this.columns = columns;
		this.rows = rows;
	}

	start(onInput: (data: string) => void, onResize: () => void): void {
		this.onInput = onInput;
		this.onResize = onResize;
		this.started = true;
	}

	stop(): void {
		this.started = false;
		this.onInput = undefined;
		this.onResize = undefined;
	}

	write(data: string): void {
		this.writes.push(data);
	}

	hideCursor(): void {
		// CSI ?25l：隐藏终端硬件光标。
		this.writes.push("\x1b[?25l");
	}

	showCursor(): void {
		// CSI ?25h：恢复显示终端硬件光标。
		this.writes.push("\x1b[?25h");
	}

	/** 向已启动的 TUI 注入原始按键序列。 */
	sendInput(data: string): void {
		this.onInput?.(data);
	}

	/** 模拟终端窗口缩放。 */
	resize(columns: number, rows: number): void {
		this.columns = columns;
		this.rows = rows;
		this.onResize?.();
	}

	/** 读取从指定写入序号开始的纯文本输出（已剥离 ANSI 控制序列）。 */
	plainOutput(fromIndex = 0): string {
		return stripVTControlCharacters(this.writes.slice(fromIndex).join(""));
	}
}
