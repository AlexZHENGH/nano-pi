import type { Component } from "../component.ts";
// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
import { visibleWidth, wrapTextWithAnsi } from "../utils.ts";

/**
 * 自动折行文本组件，内置按宽度缓存（`cachedWidth` / `cachedLines`）：
 * 只要文本未变且终端宽度未变，后续帧直接返回缓存的行数组，避免在长对话里重复排版历史消息。
 * 与官方 `@earendil-works/pi-tui` 的 `Text` 保持相同的构造参数顺序。
 */
export class Text implements Component {
	private text: string;
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: 完成 TODO 后删除这一行
	private paddingX: number;
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: 完成 TODO 后删除这一行
	private paddingY: number;
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: 完成 TODO 后删除这一行
	private customBgFn?: (text: string) => string;

	// 按宽度缓存渲染结果，setText() 或 invalidate() 时清空。
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: 完成 TODO 后删除这一行
	private cachedWidth?: number;
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: 完成 TODO 后删除这一行
	private cachedLines?: string[];

	constructor(text = "", paddingX = 1, paddingY = 1, customBgFn?: (text: string) => string) {
		this.text = text;
		this.paddingX = Math.max(0, paddingX);
		this.paddingY = Math.max(0, paddingY);
		this.customBgFn = customBgFn;
	}

	/** 更新文本内容并主动使缓存失效（流式输出时高频调用）。 */
	setText(text: string): void {
		if (this.text === text) return;
		this.text = text;
		this.invalidate();
	}

	/** 返回当前原始文本内容。 */
	getText(): string {
		return this.text;
	}

	/** 清空按宽度缓存的渲染行。 */
	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		width: number,
	): string[] {
		// 1. 命中缓存（this.cachedLines !== undefined && this.cachedWidth === width）时直接返回 this.cachedLines。
		// 2. 若 text 为空字符串，缓存并返回 []。
		// 3. 计算内容区可用宽度 contentWidth = Math.max(1, width - this.paddingX * 2)，
		//    将制表符 "\t" 替换为 3 个空格后调用 wrapTextWithAnsi(..., contentWidth) 得到折行后的行数组。
		// 4. 为每一行加上左右内边距（leftMargin = " ".repeat(this.paddingX)），
		//    再按 width 补齐右侧空格（rightPad = Math.max(0, width - visibleWidth(withLeft))），
		//    若传入了 this.customBgFn 则套上背景样式函数。
		// 5. 按 this.paddingY 在上下各追加对应数量的空白行（若有 customBgFn 同样套背景样式），
		//    写入 this.cachedWidth / this.cachedLines 后返回。
		// TODO: 实现带宽度缓存与内边距的 Text.render(width)
		return [];
	}
}
