/**
 * `nano-pi-tui` 的最小终端抽象：
 * 真实终端（`ProcessTerminal`）与离线测试虚拟终端（`MemoryTerminal`）都实现同一套契约。
 * 与官方 `@earendil-works/pi-tui` 的 `Terminal` 相比：省略了主屏与 Kitty 键盘协议相关的
 * `kittyProtocolActive`、`moveBy`、`clearLine`、`clearFromCursor`、`clearScreen`、`setTitle`、`drainInput` 等方法，
 * 只保留备用屏全屏渲染必需的最小读写与光标控制接口。
 */
export type Terminal = {
	/** 启动终端：进入原始输入模式并开始分发按键与窗口尺寸变化事件。 */
	start(onInput: (data: string) => void, onResize: () => void): void;
	/** 停止终端：恢复原始输入模式并移除事件监听。 */
	stop(): void;
	/** 向终端写入 ANSI 序列或文本。 */
	write(data: string): void;
	/** 当前终端列宽。 */
	readonly columns: number;
	/** 当前终端行数。 */
	readonly rows: number;
	/** 隐藏终端硬件光标。 */
	hideCursor(): void;
	/** 显示终端硬件光标。 */
	showCursor(): void;
};

/**
 * 基于 Node.js `process.stdin` / `process.stdout` 的真实终端实现。
 */
export class ProcessTerminal implements Terminal {
	private stdinHandler?: (data: string) => void;
	private resizeHandler?: () => void;
	private wasRaw = false;

	get columns(): number {
		return process.stdout.columns || 80;
	}

	get rows(): number {
		return process.stdout.rows || 24;
	}

	start(onInput: (data: string) => void, onResize: () => void): void {
		this.stdinHandler = onInput;
		this.resizeHandler = onResize;

		if (process.stdin.isTTY) {
			this.wasRaw = process.stdin.isRaw;
			process.stdin.setRawMode(true);
		}
		process.stdin.setEncoding("utf8");
		process.stdin.resume();
		process.stdin.on("data", onInput);
		process.stdout.on("resize", onResize);
	}

	stop(): void {
		if (this.stdinHandler) {
			process.stdin.off("data", this.stdinHandler);
			this.stdinHandler = undefined;
		}
		if (this.resizeHandler) {
			process.stdout.off("resize", this.resizeHandler);
			this.resizeHandler = undefined;
		}
		if (process.stdin.isTTY) {
			process.stdin.setRawMode(this.wasRaw);
		}
		process.stdin.pause();
	}

	write(data: string): void {
		process.stdout.write(data);
	}

	hideCursor(): void {
		// CSI ?25l（DECTCEM 关）：隐藏终端硬件光标，防止差分刷新时出现光标乱跳。
		process.stdout.write("\x1b[?25l");
	}

	showCursor(): void {
		// CSI ?25h（DECTCEM 开）：恢复显示终端硬件光标（退出时必须还原）。
		process.stdout.write("\x1b[?25h");
	}
}
