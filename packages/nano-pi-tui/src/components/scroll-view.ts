import { type Component, Container } from "../component.ts";
// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
import { truncateToWidth, visibleWidth } from "../utils.ts";

/** `ScrollView` 右侧滚动条显示策略。 */
export type ScrollViewScrollbar = "hidden" | "auto" | "always";

/**
 * `ScrollView` 构造选项。
 * 与官方 `@earendil-works/pi-tui` 的 `ScrollViewOptions` 相比：省略了 `axis`（仅保留纵向滚动）、
 * `overscroll`（嵌套滚动链式传递）、`scrollbarTrackStyle` / `scrollbarThumbStyle` 自定义样式函数与
 * `scrollbarHideDelayMs`（静止后自动淡出定时器）。
 */
export type ScrollViewOptions = {
	/** 内容增长时是否自动贴底跟随：`"end"` 表示自动贴底，`"none"` 表示保持当前偏移。 */
	follow?: "none" | "end";
	/** 是否标记为视口主滚动区（供 `TuiAltScreen` 路由翻页键与滚轮事件）。 */
	primary?: boolean;
	/** 滚动条策略，默认 `"auto"`（内容超出视口高度时在最右列绘制 1 列滚动条）。 */
	scrollbar?: ScrollViewScrollbar;
};

/**
 * 可滚动视口容器：
 * 把子组件渲染出的完整行数组当作“虚拟文档”，按 `scrollTop` 裁出当前视口可见的 `height` 行；
 * 支持 `follow: "end"` 自动贴底跟随，向上滚动回看历史时自动脱离贴底，滚回底部后恢复跟随。
 */
export class ScrollView extends Container {
	readonly child: Component;
	readonly followEnd: boolean;
	readonly primary: boolean;
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: 完成 TODO 后删除这一行
	private currentScrollbar: ScrollViewScrollbar;
	private currentScrollTop = 0;
	private contentHeight = 0;
	private currentViewportHeight = 0;
	private followingEnd: boolean;
	private onScrollChange?: () => void;

	constructor(component: Component, options: ScrollViewOptions = {}) {
		super();
		this.child = component;
		super.addChild(component);
		this.followEnd = (options.follow ?? "none") === "end";
		this.primary = options.primary ?? false;
		this.currentScrollbar = options.scrollbar ?? "auto";
		this.followingEnd = this.followEnd;
	}

	/** 当前视口顶部对应的文档起始行号（0-indexed）。 */
	get scrollTop(): number {
		return this.currentScrollTop;
	}

	/** 当前是否处于贴底跟随状态。 */
	get isFollowingEnd(): boolean {
		return this.followingEnd;
	}

	/** 最近一次布局分配到的视口行数。 */
	get viewportHeight(): number {
		return this.currentViewportHeight;
	}

	/** 由 `TuiAltScreen` 注入刷新回调，使 `scrollBy()` 等方法能主动触发重绘。 */
	setRequestRender(callback: (() => void) | undefined): void {
		this.onScrollChange = callback;
	}

	/** 跳转到指定行号并自动钳位到合法范围。 */
	scrollTo(target: number): void {
		const maxScrollTop = Math.max(0, this.contentHeight - this.currentViewportHeight);
		const clamped = Math.max(0, Math.min(maxScrollTop, Math.floor(target)));
		this.currentScrollTop = clamped;
		if (this.followEnd) {
			this.followingEnd = clamped >= maxScrollTop;
		}
		this.onScrollChange?.();
	}

	/** 相对当前 `scrollTop` 滚动 `lines` 行（负数向上回看，正数向下），返回实际移动行数。 */
	scrollBy(lines: number): number {
		const before = this.currentScrollTop;
		this.scrollTo(before + lines);
		return this.currentScrollTop - before;
	}

	/** 滚动到文档最顶部。 */
	scrollToStart(): void {
		this.scrollTo(0);
	}

	/** 滚动到文档最底部，并恢复 `follow: "end"` 自动跟随。 */
	scrollToEnd(): void {
		const maxScrollTop = Math.max(0, this.contentHeight - this.currentViewportHeight);
		this.currentScrollTop = maxScrollTop;
		if (this.followEnd) {
			this.followingEnd = true;
		}
		this.onScrollChange?.();
	}

	/** 按给定视口宽高裁出当前可见的 `height` 行（超出视口时按需绘制右侧 1 列滚动条）。 */
	renderViewport(
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		width: number,
		height: number,
	): string[] {
		// 1. 若 height <= 0 返回 []；先按 width 渲染 this.child.render(width)。
		// 2. 判断是否显示右侧 1 列滚动条：
		//    showBar = width > 1 && (this.currentScrollbar === "always" || (this.currentScrollbar === "auto" && rawLines.length > height))；
		//    若 showBar 为 true，将内容区宽度缩为 contentWidth = width - 1 并重新调用 this.child.render(contentWidth)，
		//    防止折行文本与滚动条列重叠。
		// 3. 更新 this.currentViewportHeight = height 与 this.contentHeight = lines.length；
		//    计算 maxScrollTop = Math.max(0, lines.length - height)：
		//    - 若 this.followingEnd 为 true，令 this.currentScrollTop = maxScrollTop；
		//    - 否则将 this.currentScrollTop 钳位到 [0, maxScrollTop]。
		// 4. 切片出 visible = lines.slice(this.currentScrollTop, this.currentScrollTop + height) 并补空行至 height 行。
		// 5. 若不需要滚动条，直接返回 visible；
		//    若需要滚动条，按滑块比例计算 thumbHeight 与 thumbTop，为每行右侧补空格到 contentWidth 后拼上 "┃"（滑块）或 "│"（轨道）。
		// TODO: 实现 ScrollView 视口切片、贴底跟随与右侧滚动条渲染
		return Array.from({ length: Math.max(0, height) }, () => "");
	}
}
