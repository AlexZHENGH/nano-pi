import type { Component } from "../component.ts";
import { truncateToWidth, visibleWidth } from "../utils.ts";

/**
 * 单行截断文本组件（常用于顶部标题栏与底部状态栏）：
 * 只取第一行文本，超出可用宽度时通过 `truncateToWidth()` 截断并追加 `...`，确保绝不折行破坏视口高度。
 */
export class TruncatedText implements Component {
	private text: string;
	private paddingX: number;
	private paddingY: number;

	constructor(text: string, paddingX = 0, paddingY = 0) {
		this.text = text;
		this.paddingX = Math.max(0, paddingX);
		this.paddingY = Math.max(0, paddingY);
	}

	/** 更新单行文案。 */
	setText(text: string): void {
		this.text = text;
	}

	invalidate(): void {}

	render(width: number): string[] {
		const result: string[] = [];
		const emptyLine = " ".repeat(Math.max(0, width));

		for (let i = 0; i < this.paddingY; i += 1) {
			result.push(emptyLine);
		}

		// 只取首个换行符之前的内容，保证严格单行。
		const newlineIdx = this.text.indexOf("\n");
		const singleLine = newlineIdx === -1 ? this.text : this.text.slice(0, newlineIdx);
		const availableWidth = Math.max(1, width - this.paddingX * 2);
		const displayText = truncateToWidth(singleLine, availableWidth);
		const leftPad = " ".repeat(this.paddingX);
		const withLeft = `${leftPad}${displayText}`;
		const rightPad = " ".repeat(Math.max(0, width - visibleWidth(withLeft)));
		result.push(`${withLeft}${rightPad}`);

		for (let i = 0; i < this.paddingY; i += 1) {
			result.push(emptyLine);
		}

		return result;
	}
}
