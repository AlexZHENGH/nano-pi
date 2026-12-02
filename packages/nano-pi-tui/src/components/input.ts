import type { Component, Focusable } from "../component.ts";
import { matchesKey } from "../keys.ts";
import { ANSI_RESET, truncateToWidth, visibleWidth } from "../utils.ts";

/**
 * 单行输入框构造选项。
 * 与官方 `@earendil-works/pi-tui` 的 `InputOptions` 完全一致。
 */
export type InputOptions = {
	/** 行首提示符，默认为 `"> "`。 */
	prompt?: string;
	/** 输入为空时显示的占位文案。 */
	placeholder?: string;
	/** 占位文案的样式包装函数，默认使用 ANSI dim 置灰（`\x1b[2m...\x1b[0m`）。 */
	placeholderStyle?: (text: string) => string;
};

/**
 * 单行交互式文本输入框：
 * - 获得焦点（`focused = true`）时通过反色伪光标（`\x1b[7m...\x1b[27m`）显示光标位置；
 * - 输入为空时显示置灰占位符（ghost text），光标停在占位符第 1 个字符上；
 * - 支持中英文字符插入、`Backspace`、`Delete`、`Left`/`Right`、`Home`/`End`（含 `Ctrl+A`/`Ctrl+E`）、`Enter` 提交与 `Escape` 回调。
 * 与官方 `@earendil-works/pi-tui` 的 `Input` 相比：省略了 kill-ring（`Ctrl+K`/`U`/`Y`）、撤销栈、按词跳转、
 * 括号粘贴（Bracketed Paste）、水平滚动窗口与鼠标点击定位，聚焦最简 Agent TUI 必需的单行输入能力。
 */
export class Input implements Component, Focusable {
	focused = false;
	onSubmit?: (value: string) => void;
	onEscape?: () => void;

	// 按 Unicode 码点数组存储输入内容，避免按 UTF-16 索引切片把中文/Emoji 代理对劈坏。
	private chars: string[] = [];
	private cursor = 0;
	private readonly prompt: string;
	private readonly placeholder: string;
	private readonly placeholderStyle: (text: string) => string;

	constructor(options: InputOptions = {}) {
		this.prompt = options.prompt ?? "> ";
		this.placeholder = options.placeholder ?? "";
		// SGR \x1b[2m：开启暗淡/置灰（dim）样式；\x1b[0m：重置样式。
		this.placeholderStyle = options.placeholderStyle ?? ((text) => `\x1b[2m${text}${ANSI_RESET}`);
	}

	/** 读取当前完整输入文本。 */
	getValue(): string {
		return this.chars.join("");
	}

	/** 以编程方式覆写输入内容并将光标移至末尾。 */
	setValue(value: string): void {
		this.chars = [...value];
		this.cursor = this.chars.length;
	}

	invalidate(): void {}

	/**
	 * 处理来自终端的原始按键流：
	 * 1. `matchesKey(data, "enter")`：调用 `this.onSubmit?.(this.getValue())`；
	 * 2. `matchesKey(data, "escape")`：调用 `this.onEscape?.()`；
	 * 3. `matchesKey(data, "backspace")`：若 `cursor > 0`，删除光标前一个字符并 `cursor -= 1`；
	 * 4. `matchesKey(data, "delete")`：若 `cursor < chars.length`，删除光标所在字符；
	 * 5. `matchesKey(data, "left")` / `"right"`：在 `[0, chars.length]` 内左右移动 `cursor`；
	 * 6. `matchesKey(data, "home")` / `"ctrl+a"`：`cursor = 0`；
	 *    `matchesKey(data, "end")` / `"ctrl+e"`：`cursor = chars.length`；
	 * 7. 其余不含控制字符（不含 `\x1b` 或码点 `< 0x20` / `=== 0x7f`）的可见字符片段：
	 *    用 `[...data]` 按码点插入到 `this.chars` 的 `this.cursor` 处并相应推进 `this.cursor`。
	 */
	handleInput(data: string): void {
		if (matchesKey(data, "enter")) {
			this.onSubmit?.(this.getValue());
			return;
		}
		if (matchesKey(data, "escape")) {
			this.onEscape?.();
			return;
		}
		if (matchesKey(data, "backspace")) {
			if (this.cursor > 0) {
				this.chars.splice(this.cursor - 1, 1);
				this.cursor -= 1;
			}
			return;
		}
		if (matchesKey(data, "delete")) {
			if (this.cursor < this.chars.length) {
				this.chars.splice(this.cursor, 1);
			}
			return;
		}
		if (matchesKey(data, "left")) {
			this.cursor = Math.max(0, this.cursor - 1);
			return;
		}
		if (matchesKey(data, "right")) {
			this.cursor = Math.min(this.chars.length, this.cursor + 1);
			return;
		}
		if (matchesKey(data, "home") || matchesKey(data, "ctrl+a")) {
			this.cursor = 0;
			return;
		}
		if (matchesKey(data, "end") || matchesKey(data, "ctrl+e")) {
			this.cursor = this.chars.length;
			return;
		}

		// 过滤未识别的转义序列（以 ESC \x1b 开头）与控制字节（< 0x20 或 DEL 0x7f），仅插入可见字符。
		if (data.includes("\x1b")) return;
		const printable = [...data].filter((ch) => {
			const cp = ch.codePointAt(0) ?? 0;
			return cp >= 0x20 && cp !== 0x7f;
		});
		if (printable.length === 0) return;

		this.chars.splice(this.cursor, 0, ...printable);
		this.cursor += printable.length;
	}

	render(width: number): string[] {
		const maxContentWidth = Math.max(1, width - visibleWidth(this.prompt));

		// 空输入状态：渲染置灰 placeholder（聚焦时把首字符反色作为伪光标）。
		if (this.chars.length === 0) {
			if (this.placeholder.length === 0) {
				// SGR \x1b[7m：开启反色（reverse video）；\x1b[27m：关闭反色。
				const cursorGlyph = this.focused ? "\x1b[7m \x1b[27m" : "";
				return [`${this.prompt}${cursorGlyph}`];
			}
			const hint = truncateToWidth(this.placeholder, maxContentWidth);
			if (!this.focused) {
				return [`${this.prompt}${this.placeholderStyle(hint)}`];
			}
			const hintChars = [...hint];
			const first = hintChars[0] ?? " ";
			const rest = hintChars.slice(1).join("");
			// 聚焦且为空时：第 1 个占位字符反色（\x1b[7m...\x1b[27m），其余保持置灰。
			return [`${this.prompt}\x1b[7m${first}\x1b[27m${rest ? this.placeholderStyle(rest) : ""}`];
		}

		// 非空输入状态：聚焦时在 cursor 位置插入反色伪光标。
		if (!this.focused) {
			const text = truncateToWidth(this.getValue(), maxContentWidth);
			return [`${this.prompt}${text}`];
		}

		const before = this.chars.slice(0, this.cursor).join("");
		const atCursor = this.chars[this.cursor] ?? " ";
		const after = this.chars.slice(this.cursor + 1).join("");
		// SGR \x1b[7m / \x1b[27m：反色高亮当前光标所在字符（或末尾空格）。
		const raw = `${before}\x1b[7m${atCursor}\x1b[27m${after}`;
		return [`${this.prompt}${truncateToWidth(raw, maxContentWidth)}`];
	}
}
