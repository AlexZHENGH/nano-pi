/**
 * `nano-pi-tui` 统一的终端组件契约。
 * 每个组件都根据传入的终端列宽 `width` 返回它占据的文本行数组（每行可见宽度不应超过 `width`）。
 */
export type Component = {
	/** 给定终端列宽，返回组件当前渲染出的文本行数组。 */
	render(width: number): string[];
	/**
	 * 可选的全屏视口渲染协议（`VStack` 与 `ScrollView` 实现）：
	 * 给定当前视口分配的宽与高，返回严格对应 `height` 行的文本数组。
	 * 与官方 `@earendil-works/pi-tui` 的 `[LAYOUT_NODE]` 独立求解树相比，
	 * 该教学协议直接自顶向下传递高度，省去了鼠标选词坐标反查所需的布局树缓存。
	 */
	renderViewport?(width: number, height: number): string[];
	/** 当组件获得焦点时，接收来自终端的原始按键数据。 */
	handleInput?(data: string): void;
	/** 通知组件清空内部渲染缓存（例如终端宽度变化或强制重绘时）。 */
	invalidate?(): void;
};

/**
 * 纵向容器组件：按添加顺序依次调用子组件的 `render(width)` 并拼接结果行数组。
 * 与官方 `@earendil-works/pi-tui` 的 `Container` 接口保持一致。
 */
export class Container implements Component {
	children: Component[] = [];

	/** 向容器末尾追加一个子组件。 */
	addChild(component: Component): void {
		this.children.push(component);
	}

	/** 从容器中移除指定子组件（若存在）。 */
	removeChild(component: Component): void {
		const index = this.children.indexOf(component);
		if (index !== -1) {
			this.children.splice(index, 1);
		}
	}

	/** 清空所有子组件。 */
	clear(): void {
		this.children = [];
	}

	/** 递归使所有子组件的渲染缓存失效。 */
	invalidate(): void {
		for (const child of this.children) {
			child.invalidate?.();
		}
	}

	/** 按顺序拼接所有子组件的渲染行。 */
	render(width: number): string[] {
		const lines: string[] = [];
		for (const child of this.children) {
			lines.push(...child.render(width));
		}
		return lines;
	}
}
