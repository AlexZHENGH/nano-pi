import {
	ANSI_RESET,
	Box,
	Container,
	stripTerminalSequences,
	Text,
	TruncatedText,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "nano-pi-tui";
import { describe, expect, it } from "vitest";

describe("nano-pi-tui 文本排版工具与基础展示组件", () => {
	it.skip("truncateToWidth 按显示列宽截断中文与 ANSI 彩色文本，保留前缀样式且不泄漏", () => {
		expect(visibleWidth("你好AB")).toBe(6);
		// \x1b[31m 为红色前景、\x1b[0m 为重置样式，均不占显示列宽。
		expect(visibleWidth("\x1b[31m红色\x1b[0m")).toBe(4);

		// 未超宽时原样返回。
		expect(truncateToWidth("短文本", 10)).toBe("短文本");

		// 超宽时按列宽截断并追加省略号，确保总宽度不超过 maxWidth。
		const plain = truncateToWidth("这是一段很长的中文状态栏文案", 12);
		expect(plain).toBe("这是一段...");
		expect(visibleWidth(plain)).toBeLessThanOrEqual(12);

		// 含 ANSI 颜色（\x1b[33m 黄色前景）时不能从转义序列中间劈开，且结尾应补上样式重置（\x1b[0m）。
		const colored = truncateToWidth("\x1b[33m警告：库存不足请补货\x1b[0m", 10);
		expect(colored.startsWith("\x1b[33m")).toBe(true);
		expect(colored.endsWith(ANSI_RESET)).toBe(true);
		expect(stripTerminalSequences(colored)).toBe("警告：...");
		expect(visibleWidth(colored)).toBeLessThanOrEqual(10);
	});

	it.skip("wrapTextWithAnsi 正确按列宽折行中英文并在跨行时延续 ANSI 样式", () => {
		// \x1b[32m 开启绿色前景，跨行折行后应在行尾补 \x1b[0m 并在下一行开头重新补上 \x1b[32m。
		const lines = wrapTextWithAnsi(
			"\x1b[32m你好世界HelloWorld\x1b[0m\n第二行",
			10,
		);
		expect(lines).toHaveLength(3);
		for (const line of lines) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(10);
		}
		// 第 1 行尾与第 2 行头应正确重置并延续绿色 ANSI 样式。
		expect(lines[0].startsWith("\x1b[32m")).toBe(true);
		expect(lines[0].endsWith(ANSI_RESET)).toBe(true);
		expect(lines[1].startsWith("\x1b[32m")).toBe(true);
		expect(lines.map((l) => stripTerminalSequences(l))).toEqual([
			"你好世界He",
			"lloWorld",
			"第二行",
		]);
	});

	it.skip("Text 带宽度缓存且 setText() 使缓存失效，Box 与 TruncatedText 正确补齐整行宽度", () => {
		const text = new Text("第一版内容，用于测试宽度缓存", 1, 0);
		const first = text.render(20);
		const second = text.render(20);
		// 宽度与文本均未变化时直接命中同一份缓存数组引用。
		expect(second).toBe(first);
		for (const line of first) {
			expect(visibleWidth(line)).toBe(20);
		}

		// 修改文本后缓存失效并重新排版。
		text.setText("更新后的回复");
		const updated = text.render(20);
		expect(updated).not.toBe(first);
		expect(stripTerminalSequences(updated.join(""))).toContain("更新后的回复");

		// Box 为子组件套上左右内边距与背景函数，并把每行补齐至目标宽度。
		const box = new Box(2, 1, (line) => `[BG]${line}`);
		box.addChild(new Text("[Tool] lookup_stock: 12 件", 0, 0));
		const boxLines = box.render(24);
		expect(boxLines.length).toBeGreaterThanOrEqual(3);
		expect(boxLines[0].startsWith("[BG]")).toBe(true);
		expect(boxLines[1]).toContain("  [Tool]");

		// Container 组合 TruncatedText + Box，所有行严格不超宽。
		const root = new Container();
		root.addChild(
			new TruncatedText("超长标题：这是一段必须单行截断的标题文案"),
		);
		root.addChild(box);
		const rendered = root.render(24);
		expect(stripTerminalSequences(rendered[0])).toContain("...");
		expect(visibleWidth(rendered[0])).toBe(24);
	});
});
