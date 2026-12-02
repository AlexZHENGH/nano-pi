import { stripVTControlCharacters } from "node:util";
import type { Terminal } from "@earendil-works/pi-tui";

/**
 * 供离线测试使用的内存虚拟终端：实现官方 `@earendil-works/pi-tui` 的 `Terminal` 接口。
 * 记录每一次 `write(data)` 的原始 ANSI 输出，同时支持在测试中主动注入按键流（`sendInput`）和窗口尺寸变化（`resize`）。
 */
export class MemoryTerminal implements Terminal {
	private _columns: number;
	private _rows: number;
	private onInput?: (data: string) => void;
	private onResize?: () => void;

	/** 按调用顺序记录 `TUI` 写入终端的每一段原始数据（含 ANSI 控制序列）。 */
	readonly writes: string[] = [];
	/** 当前是否处于启动状态。 */
	started = false;

	constructor(columns = 60, rows = 20) {
		this._columns = columns;
		this._rows = rows;
	}

	get columns(): number {
		return this._columns;
	}

	get rows(): number {
		return this._rows;
	}

	get kittyProtocolActive(): boolean {
		return false;
	}

	start(onInput: (data: string) => void, onResize: () => void): void {
		this.started = true;
		this.onInput = onInput;
		this.onResize = onResize;
	}

	stop(): void {
		this.started = false;
		this.onInput = undefined;
		this.onResize = undefined;
	}

	async drainInput(): Promise<void> {}

	write(data: string): void {
		this.writes.push(data);
	}

	moveBy(lines: number): void {
		// CSI nB（CUD）：光标下移 n 行；CSI nA（CUU）：光标上移 n 行。
		if (lines > 0) this.write(`\x1b[${lines}B`);
		else if (lines < 0) this.write(`\x1b[${-lines}A`);
	}

	hideCursor(): void {
		// CSI ?25l（DECTCEM 关）：隐藏终端硬件光标。
		this.write("\x1b[?25l");
	}

	showCursor(): void {
		// CSI ?25h（DECTCEM 开）：恢复显示终端硬件光标。
		this.write("\x1b[?25h");
	}

	clearLine(): void {
		// CSI 2K（EL）：清除光标所在整行；\r（CR）：光标回到本行第 1 列。
		this.write("\x1b[2K\r");
	}

	clearFromCursor(): void {
		// CSI J（ED 0）：清除从当前光标位置到屏幕末尾的所有内容。
		this.write("\x1b[J");
	}

	clearScreen(): void {
		// CSI 2J（ED 2）：清除整个可见屏幕；CSI H（CUP）：光标归位到第 1 行第 1 列。
		this.write("\x1b[2J\x1b[H");
	}

	setTitle(_title: string): void {}

	setProgress(_active: boolean): void {}

	setProgramStatus(): void {}

	/** 向已启动的 TUI 注入模拟按键数据。 */
	sendInput(data: string): void {
		this.onInput?.(data);
	}

	/** 模拟终端窗口尺寸变化并通知 TUI 重绘。 */
	resize(columns: number, rows: number): void {
		this._columns = columns;
		this._rows = rows;
		this.onResize?.();
	}

	/** 返回从指定写入下标起去除 ANSI 控制序列后的可见文本，便于验证差分渲染。 */
	plainOutput(fromIndex = 0): string {
		return stripVTControlCharacters(this.writes.slice(fromIndex).join(""));
	}
}
