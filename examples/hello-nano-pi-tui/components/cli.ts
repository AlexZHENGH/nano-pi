import { Box, Container, Text, TruncatedText, visibleWidth } from "nano-pi-tui";

const WIDTH = 42;
const panel = new Container();

panel.addChild(
	new TruncatedText(
		"nano-pi-tui · 窄屏排版演示：这是一段用于测试单行截断的超长标题",
	),
);
panel.addChild(
	new Text(
		// SGR 颜色码：\x1b[32m 绿色前景、\x1b[36m 青色前景、\x1b[0m 重置为默认样式。
		"\x1b[32m[Assistant]\x1b[0m 中英文混排与 \x1b[36mANSI 彩色文本\x1b[0m 在 42 列窄屏下会自动折行，并且跨行样式不会丢失。",
		0,
		1,
	),
);

// SGR 256 色背景：\x1b[48;5;236m 表示启用 256 色模式（48;5）的 236 号深灰背景，行尾用 \x1b[0m 重置。
const card = new Box(1, 0, (line) => `\x1b[48;5;236m${line}\x1b[0m`);
card.addChild(new Text("[Tool] lookup_stock: KB-75 -> 12 件", 0, 0));
panel.addChild(card);

const lines = panel.render(WIDTH);
console.log(`+${"-".repeat(WIDTH)}+`);
for (const line of lines) {
	const pad = " ".repeat(Math.max(0, WIDTH - visibleWidth(line)));
	console.log(`|${line}${pad}|`);
}
console.log(`+${"-".repeat(WIDTH)}+`);
