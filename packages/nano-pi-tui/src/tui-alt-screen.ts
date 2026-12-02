import { type Component, Container, isFocusable } from "./component.ts";
import { ScrollView } from "./components/scroll-view.ts";
// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
import { isSgrMouseSequence, matchesKey, parseSgrWheel } from "./keys.ts";
import type { Terminal } from "./terminal.ts";

/**
 * 全局输入监听器返回值：
 * - `{ consume: true }` 表示该按键已被全局消费，不再继续传递给视口翻页或焦点组件；
 * - `{ data: string }` 表示改写后的按键流继续向下传递；
 * - `undefined` 表示不拦截，原样继续分发。
 */
export type TuiInputListenerResult = { consume?: boolean; data?: string } | undefined;

/** 注册到 `TuiAltScreen.addInputListener()` 的全局按键拦截函数。 */
export type TuiInputListener = (data: string) => TuiInputListenerResult;

/**
 * 进入终端备用屏幕缓冲区并清空画布：
 * - `\x1b[?1049h`（DECSET 1049）：保存当前主屏光标并切换到独立的备用屏幕缓冲区；
 * - `\x1b[2J`（ED 2）：清除整个备用屏内容；
 * - `\x1b[H`（CUP）：将光标移至第 1 行第 1 列。
 */
const ENTER_ALT_SCREEN = "\x1b[?1049h\x1b[2J\x1b[H";
/**
 * 退出备用屏幕缓冲区：
 * - `\x1b[?1049l`（DECRST 1049）：切回主屏并恢复进入前的画面与光标位置，不污染命令行历史。
 */
const LEAVE_ALT_SCREEN = "\x1b[?1049l";

/**
 * 同步输出（Synchronized Output，CSI 2026）起止标记：
 * - `\x1b[?2026h`（开启）：告知终端先缓冲后续写入，暂不刷新到屏幕；
 * - `\x1b[?2026l`（结束）：一次性原子提交本帧所有变更，消除高频重绘导致的画面撕裂与闪烁。
 */
const SYNC_START = "\x1b[?2026h";
const SYNC_END = "\x1b[?2026l";

/**
 * 开启与关闭 SGR 鼠标追踪模式：
 * - `\x1b[?1000h`（DECSET 1000）：开启基本鼠标事件上报（含滚轮）；
 * - `\x1b[?1006h`（DECSET 1006）：切换为 SGR 扩展坐标编码（`\x1b[<btn;col;rowM`），避免传统编码 223 列溢出；
 * - `\x1b[?1006l\x1b[?1000l`：退出时依次关闭，还原终端默认鼠标行为。
 */
// biome-ignore lint/correctness/noUnusedVariables: 完成 TODO 后删除这一行
const ENABLE_SGR_MOUSE = "\x1b[?1000h\x1b[?1006h";
// biome-ignore lint/correctness/noUnusedVariables: 完成 TODO 后删除这一行
const DISABLE_SGR_MOUSE = "\x1b[?1006l\x1b[?1000l";

/**
 * `TuiAltScreen` 构造选项。
 * 与官方 `@earendil-works/pi-tui` 的 `TuiAltScreenOptions` 相比：省略了鼠标选词复制（`copyOnSelect`/`copySelection`）、
 * `Ctrl+F` 全屏搜索样式、OSC 8 链接打开回调与右键粘贴，只保留鼠标滚轮开关与滚动步长。
 */
export type TuiAltScreenOptions = {
	/** 是否开启 SGR 鼠标滚轮追踪，默认为 `true`。 */
	mouse?: boolean;
	/** 每次滚轮刻度滚动的逻辑行数，默认为 `3`。 */
	wheelScrollLines?: number;
};

/** 帧率节流间隔（约 60fps），把高频流式更新合并到同一帧输出。 */
const FRAME_INTERVAL_MS = 16;

/**
 * 备用屏全屏渲染器（对标 `@earendil-works/pi-tui` 的 `TuiAltScreen`）：
 * 启动时切入备用缓冲区（`\x1b[?1049h`），每帧渲染出固定 `rows` 行视口数组，
 * 与上一帧逐行对比后，仅对变化行通过绝对坐标 `\x1b[row;1H` 配合 CSI 2026 同步输出原地覆写；
 * 退出时切回主屏（`\x1b[?1049l`），不污染用户原有的命令行历史。
 * 与官方 `@earendil-works/pi-tui` 的 `TuiAltScreen` 相比：省略了 `TuiAltScreenOptions`（自定义鼠标选词与 OSC 52 复制、
 * `Ctrl+F` 全屏搜索、OSC 8 超链接点击、Kitty 图片协议、`flash` 瞬时提示与 `Overlay` 浮层栈），
 * 聚焦备用屏渲染引擎与最简 Agent TUI 核心能力。
 */
export class TuiAltScreen {
	readonly terminal: Terminal;
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: 完成 TODO 后删除这一行
	private readonly mouseEnabled: boolean;
	private readonly wheelScrollLines: number;
	private layoutRoot?: Component;
	private focusedComponent: Component | null = null;
	private inputListeners = new Set<TuiInputListener>();
	private started = false;
	private renderPending = false;
	private renderTimer?: ReturnType<typeof setTimeout>;
	private lastRenderTime = 0;

	// 上一帧的视口快照，用于按行差分与 getScreenLines() 测试断言。
	private previousLines: string[] = [];
	private previousWidth = 0;
	private previousHeight = 0;

	constructor(terminal: Terminal, options: TuiAltScreenOptions = {}) {
		this.terminal = terminal;
		this.mouseEnabled = options.mouse ?? true;
		this.wheelScrollLines = Math.max(1, Math.floor(options.wheelScrollLines ?? 3));
	}

	/** 设置全屏根布局组件（通常为包含顶栏、ScrollView 与底栏的 `VStack`）。 */
	setLayoutRoot(component: Component | undefined): void {
		this.layoutRoot = component;
		this.bindPrimaryScrollView();
		this.requestRender();
	}

	/** 启动备用屏渲染器：切入备用缓冲区、隐藏光标、开始接收终端事件并触发首帧渲染。 */
	start(): void {
		if (this.started) return;
		this.started = true;
		this.terminal.start(
			(data) => this.handleInput(data),
			() => this.handleResize(),
		);
		this.terminal.write(ENTER_ALT_SCREEN);
		// 若启用了鼠标滚轮支持（this.mouseEnabled），向终端写入 ENABLE_SGR_MOUSE（\x1b[?1000h\x1b[?1006h）。
		// TODO: 在 start() 中按 mouseEnabled 启用 SGR 鼠标追踪
		this.terminal.hideCursor();
		this.bindPrimaryScrollView();
		this.requestRender();
	}

	/** 停止备用屏渲染器：取消挂起帧、恢复光标、退出备用缓冲区并停止终端监听。 */
	stop(): void {
		if (!this.started) return;
		this.started = false;
		if (this.renderTimer) {
			clearTimeout(this.renderTimer);
			this.renderTimer = undefined;
		}
		this.renderPending = false;
		// 若启用了鼠标滚轮支持（this.mouseEnabled），退出前写入 DISABLE_SGR_MOUSE（\x1b[?1006l\x1b[?1000l）还原终端。
		// TODO: 在 stop() 中按 mouseEnabled 关闭 SGR 鼠标追踪
		this.terminal.showCursor();
		this.terminal.write(LEAVE_ALT_SCREEN);
		this.terminal.stop();
	}

	/** 请求重绘：在 16ms 帧窗口内合并多次调用，避免高频流式刷新导致闪烁。 */
	requestRender(): void {
		if (!this.started || this.renderPending) return;
		this.renderPending = true;
		const elapsed = Date.now() - this.lastRenderTime;
		const delay = Math.max(0, FRAME_INTERVAL_MS - elapsed);
		this.renderTimer = setTimeout(() => {
			this.renderTimer = undefined;
			this.renderPending = false;
			if (!this.started) return;
			this.lastRenderTime = Date.now();
			this.doRender();
		}, delay);
	}

	/** 返回最近一帧渲染到终端的完整行数组（供测试断言视口布局）。 */
	getScreenLines(): string[] {
		return [...this.previousLines];
	}

	/** 滚动主 `ScrollView`（若存在）。 */
	scrollBy(lines: number): void {
		this.findPrimaryScrollView()?.scrollBy(lines);
	}

	/** 滚动主 `ScrollView` 到顶部。 */
	scrollToTop(): void {
		this.findPrimaryScrollView()?.scrollToStart();
	}

	/** 滚动主 `ScrollView` 到底部。 */
	scrollToBottom(): void {
		this.findPrimaryScrollView()?.scrollToEnd();
	}

	/** 设置当前接收键盘事件的焦点组件，并自动同步旧/新组件的 `focused` 标志。 */
	setFocus(component: Component | null): void {
		if (isFocusable(this.focusedComponent)) {
			this.focusedComponent.focused = false;
		}
		this.focusedComponent = component;
		if (isFocusable(component)) {
			component.focused = true;
		}
		this.requestRender();
	}

	/** 注册全局按键拦截监听器，返回用于注销该监听器的清理函数。 */
	addInputListener(listener: TuiInputListener): () => void {
		this.inputListeners.add(listener);
		return () => {
			this.inputListeners.delete(listener);
		};
	}

	/** 终端窗口尺寸变化时清空缓存并触发重绘。 */
	protected handleResize(): void {
		this.layoutRoot?.invalidate?.();
		this.requestRender();
	}

	/**
	 * 三级原始按键分发管线：
	 * 1. 先按注册顺序遍历 `this.inputListeners`：
	 *    - 若任一监听器返回 `{ consume: true }`，立即停止向下分发；
	 *    - 若返回 `{ data }`，用新的 `data` 继续后续分发；
	 * 2. 若未消费，再检查视口翻页快捷键：
	 *    - `matchesKey(currentData, "pageUp")`：调用主 `ScrollView.scrollBy(-Math.max(1, primary.viewportHeight - 2))` 并返回；
	 *    - `matchesKey(currentData, "pageDown")`：调用主 `ScrollView.scrollBy(Math.max(1, primary.viewportHeight - 2))` 并返回；
	 * 3. 最后将 `currentData` 交给 `this.focusedComponent?.handleInput?.(currentData)`，
	 *    并调用 `this.requestRender()` 触发视口重绘。
	 */
	protected handleInput(data: string): void {
		// 1. 全局按键监听优先：允许 Ctrl+C / Escape 等全局快捷键直接消费事件。
		let currentData = data;
		for (const listener of this.inputListeners) {
			const result = listener(currentData);
			if (result?.consume) return;
			if (result?.data !== undefined) {
				currentData = result.data;
			}
		}

		// 2. 视口滚轮与翻页：先处理 SGR 鼠标滚轮（parseSgrWheel(currentData)），再处理 PageUp / PageDown。
		//    - 若 wheelDelta !== 0：调用主 ScrollView.scrollBy(wheelDelta * this.wheelScrollLines) 并直接返回；
		//    - 若 isSgrMouseSequence(currentData) 为 true：直接消费掉（返回），避免未处理的鼠标点击序列落入输入框。
		// TODO: 接入 SGR 鼠标滚轮路由与其余鼠标序列消费
		const primary = this.findPrimaryScrollView();
		if (primary) {
			const pageStep = Math.max(1, primary.viewportHeight - 2);
			if (matchesKey(currentData, "pageUp")) {
				primary.scrollBy(-pageStep);
				return;
			}
			if (matchesKey(currentData, "pageDown")) {
				primary.scrollBy(pageStep);
				return;
			}
		}

		// 3. 焦点组件分发：交给当前聚焦的 Input 等组件并请求视口重绘。
		if (this.focusedComponent?.handleInput) {
			this.focusedComponent.handleInput(currentData);
			this.requestRender();
		}
	}

	/** 递归查找布局树中标记为 `primary: true` 的 `ScrollView` 并注入重绘回调。 */
	private findPrimaryScrollView(
		node: Component | undefined = this.layoutRoot,
	): ScrollView | undefined {
		if (!node) return undefined;
		if (node instanceof ScrollView && node.primary) return node;
		if (node instanceof Container) {
			for (const child of node.children) {
				const found = this.findPrimaryScrollView(child);
				if (found) return found;
			}
		}
		return undefined;
	}

	private bindPrimaryScrollView(): void {
		const primary = this.findPrimaryScrollView();
		primary?.setRequestRender(() => this.requestRender());
	}

	/**
	 * 执行单帧视口渲染与按行差分输出：
	 * 1. 读取当前终端宽 width = this.terminal.columns、高 height = this.terminal.rows；
	 * 2. 生成恰好 height 行的 nextLines（若 layoutRoot 实现 renderViewport 则调用之，否则调用 render(width) 后截断或补空行）；
	 * 3. 判断是否需要全量重绘（尺寸变化或 previousLines.length !== height）；
	 * 4. 遍历每一行 r（0..height-1）：若需要全量重绘或 nextLines[r] !== this.previousLines[r]，
	 *    收集 `\x1b[${r + 1};1H\x1b[2K${nextLines[r]}`
	 *    （其中 `\x1b[row;1H` 是 CUP 绝对定位到第 row 行第 1 列，`\x1b[2K` 是 EL 清除该行旧内容）；
	 * 5. 若有变化行，将其包裹在 SYNC_START + ... + SYNC_END 中一次性写入 this.terminal.write(...)；
	 * 6. 更新 this.previousLines、this.previousWidth 与 this.previousHeight。
	 */
	protected doRender(): void {
		const width = Math.max(1, this.terminal.columns);
		const height = Math.max(1, this.terminal.rows);

		const rendered = this.layoutRoot?.renderViewport
			? this.layoutRoot.renderViewport(width, height)
			: (this.layoutRoot?.render(width) ?? []);
		const nextLines = rendered.slice(0, height);
		while (nextLines.length < height) {
			nextLines.push("");
		}

		const fullRedraw =
			width !== this.previousWidth ||
			height !== this.previousHeight ||
			this.previousLines.length !== height;

		const chunks: string[] = [];
		for (let r = 0; r < height; r += 1) {
			if (fullRedraw || nextLines[r] !== this.previousLines[r]) {
				// CSI row;1H（CUP）绝对定位到第 r+1 行第 1 列；CSI 2K（EL）清除该行旧内容后再写入新行。
				chunks.push(`\x1b[${r + 1};1H\x1b[2K${nextLines[r]}`);
			}
		}

		if (chunks.length > 0) {
			this.terminal.write(`${SYNC_START}${chunks.join("")}${SYNC_END}`);
		}

		this.previousLines = nextLines;
		this.previousWidth = width;
		this.previousHeight = height;
	}
}
