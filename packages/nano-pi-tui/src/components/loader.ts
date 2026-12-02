import type { TuiAltScreen } from "../tui-alt-screen.ts";
import { Text } from "./text.ts";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * 终端加载指示组件（继承自 `Text`）：
 * 内部每 80ms 轮播一帧盲文旋转字符，并主动调用 `tui.requestRender()` 触发视口差分刷新。
 * 退出或任务取消时务必调用 `stop()` 清理定时器，防止 Node.js 事件循环挂起。
 * 与官方 `@earendil-works/pi-tui` 的 `Loader` 相比：省略了自定义帧序列配置 `LoaderIndicatorOptions`，
 * 构造参数顺序与官方保持完全一致，便于无缝替换。
 */
export class Loader extends Text {
	private tui: TuiAltScreen;
	private spinnerColorFn: (str: string) => string;
	private messageColorFn: (str: string) => string;
	private message: string;
	private frameIndex = 0;
	private timer?: ReturnType<typeof setInterval>;

	constructor(
		tui: TuiAltScreen,
		spinnerColorFn: (str: string) => string,
		messageColorFn: (str: string) => string,
		message = "Loading...",
	) {
		super("", 0, 0);
		this.tui = tui;
		this.spinnerColorFn = spinnerColorFn;
		this.messageColorFn = messageColorFn;
		this.message = message;
		this.updateFrame();
	}

	/** 启动 80ms 轮播定时器并立即刷新首帧。 */
	start(): void {
		if (this.timer) return;
		this.updateFrame();
		this.timer = setInterval(() => {
			this.frameIndex = (this.frameIndex + 1) % SPINNER_FRAMES.length;
			this.updateFrame();
		}, 80);
	}

	/** 停止并清理内部定时器。 */
	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	/** 动态更新提示文案并请求重绘。 */
	setMessage(message: string): void {
		this.message = message;
		this.updateFrame();
	}

	private updateFrame(): void {
		const frame = SPINNER_FRAMES[this.frameIndex];
		this.setText(`${this.spinnerColorFn(frame)} ${this.messageColorFn(this.message)}`);
		this.tui.requestRender();
	}
}
