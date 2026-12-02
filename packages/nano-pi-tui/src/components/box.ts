import type { Component } from "../component.ts";
import { truncateToWidth, visibleWidth } from "../utils.ts";

/**
 * 带内边距与可选背景色的卡片容器组件（常用于包裹工具执行卡片或引用块）。
 * 子组件在扣除了左右 `paddingX` 的内容宽度内渲染，最终每行再补齐到完整的 `width`。
 * 与官方 `@earendil-works/pi-tui` 相比：省略了 `Box` 自身的渲染缓存优化，每次随父容器按 `width` 现算（缓存策略已在 `Text` 中演示）。
 */
export class Box implements Component {
	children: Component[] = [];
	private paddingX: number;
	private paddingY: number;
	private bgFn?: (text: string) => string;

	constructor(paddingX = 1, paddingY = 1, bgFn?: (text: string) => string) {
		this.paddingX = Math.max(0, paddingX);
		this.paddingY = Math.max(0, paddingY);
		this.bgFn = bgFn;
	}

	/** 向容器末尾追加子组件。 */
	addChild(component: Component): void {
		this.children.push(component);
	}

	/** 从容器移除指定子组件。 */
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

	/** 递归使所有子组件缓存失效。 */
	invalidate(): void {
		for (const child of this.children) {
			child.invalidate?.();
		}
	}

	render(width: number): string[] {
		// 1. 若 this.children 为空，直接返回 []。
		if (this.children.length === 0) return [];

		// 2. 计算内部内容宽度 contentWidth = Math.max(1, width - this.paddingX * 2)，
		//    收集所有子组件 child.render(contentWidth) 的行数组；若总行数为 0 返回 []。
		const contentWidth = Math.max(1, width - this.paddingX * 2);
		const childLines: string[] = [];
		for (const child of this.children) {
			childLines.push(...child.render(contentWidth));
		}
		if (childLines.length === 0) return [];

		// 3. 定义整行格式化辅助逻辑：
		//    - 对每条内容行，若可见宽度超出 contentWidth 则先用 truncateToWidth(..., contentWidth) 保底裁切；
		//    - 拼接左内边距 " ".repeat(this.paddingX) + 内容行，并在右侧补空格至总可见宽度等于 width；
		//    - 若配置了 this.bgFn，则对整行（含上下 paddingY 的空行）调用 this.bgFn(line)。
		const leftPad = " ".repeat(this.paddingX);
		const applyBg = (line: string) => (this.bgFn ? this.bgFn(line) : line);
		const formatted = childLines.map((line) => {
			const safeLine =
				visibleWidth(line) > contentWidth ? truncateToWidth(line, contentWidth) : line;
			const withLeft = `${leftPad}${safeLine}`;
			const rightPad = " ".repeat(Math.max(0, width - visibleWidth(withLeft)));
			return applyBg(`${withLeft}${rightPad}`);
		});

		// 4. 按 paddingY 拼出上下留白行与中间内容行并返回。
		const emptyLine = applyBg(" ".repeat(Math.max(0, width)));
		const verticalPad = Array.from({ length: this.paddingY }, () => emptyLine);
		return [...verticalPad, ...formatted, ...verticalPad];
	}
}
