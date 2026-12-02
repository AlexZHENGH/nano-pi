import { stripVTControlCharacters } from "node:util";

const graphemeSegmenter = new Intl.Segmenter("en", {
	granularity: "grapheme",
});

/**
 * 终端重置所有样式的 SGR（Select Graphic Rendition）序列：
 * `\x1b[` 即 ESC + `[`（CSI 引导符），`0m` 表示恢复默认前景色、背景色与粗体/下划线等属性。
 */
export const ANSI_RESET = "\x1b[0m";

/**
 * 词法切分后的单个文本片段：
 * - `ansi`：零宽度的终端控制序列（如颜色 SGR、OSC 8 链接等）；
 * - `grapheme`：单个可见字素簇及其终端显示列宽（0、1 或 2）。
 */
export type AnsiToken =
	| { type: "ansi"; value: string }
	| { type: "grapheme"; value: string; width: number };

/**
 * 去除字符串中的 ANSI / VT 控制序列（如颜色、光标移动、同步输出标记等）。
 * 底层直接复用 Node.js 内置的 `stripVTControlCharacters`，避免引入第三方依赖。
 */
export function stripTerminalSequences(text: string): string {
	return stripVTControlCharacters(text);
}

/** 判断单个 Unicode 码点在等宽终端中是否占据 2 列（常见东亚宽字符与 Emoji）。 */
function isWideCodePoint(cp: number): boolean {
	return (
		(cp >= 0x1100 && cp <= 0x115f) || // Hangul Jamo
		cp === 0x2329 ||
		cp === 0x232a ||
		(cp >= 0x2e80 && cp <= 0x303e) || // CJK 部首与标点
		(cp >= 0x3040 && cp <= 0xa4cf) || // 日文假名、CJK 统一表意文字
		(cp >= 0xac00 && cp <= 0xd7a3) || // 韩文音节
		(cp >= 0xf900 && cp <= 0xfaff) || // CJK 兼容表意文字
		(cp >= 0xfe10 && cp <= 0xfe19) || // 竖排标点
		(cp >= 0xfe30 && cp <= 0xfe6f) || // CJK 兼容形式
		(cp >= 0xff00 && cp <= 0xff60) || // 全角 ASCII 与标点
		(cp >= 0xffe0 && cp <= 0xffe6) || // 全角符号
		(cp >= 0x1f300 && cp <= 0x1faff) || // 常见 Emoji 区块
		(cp >= 0x20000 && cp <= 0x3fffd) // CJK 扩展区
	);
}

/** 计算单个字素簇（grapheme cluster）的终端显示列宽。 */
function graphemeWidth(grapheme: string): number {
	if (!grapheme) return 0;
	let width = 0;
	let hasVs16 = false;
	let regionalCount = 0;

	for (const ch of grapheme) {
		const cp = ch.codePointAt(0);
		if (cp === undefined) continue;
		// 忽略常见控制字符与零宽连接符。
		if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || cp === 0x200d) continue;
		// 变体选择符 VS16（U+FE0F）会强制将前面的符号按 2 列 Emoji 宽度渲染。
		if (cp === 0xfe0f) {
			hasVs16 = true;
			continue;
		}
		if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
			regionalCount += 1;
		}
		// 组合附加符号（Combining Diacritical Marks）本身不占列宽。
		if (cp >= 0x0300 && cp <= 0x036f) continue;

		const cw = isWideCodePoint(cp) ? 2 : 1;
		if (cw > width) width = cw;
	}

	if (hasVs16 || regionalCount >= 2) return 2;
	return width;
}

/**
 * 计算文本在等宽终端中的可见显示列宽：
 * 先剥离 ANSI 控制序列，再按 `Intl.Segmenter` 字素簇累加列宽（全角中文与 Emoji 计 2 列）。
 * 与官方 `@earendil-works/pi-tui` 相比：省略了完整的 Unicode EastAsianWidth 全量二分查找表与 OSC 8 超链接解析，
 * 改用精简的常见东亚宽字符/Emoji 区间表，保持零第三方依赖与教学代码可读性。
 */
export function visibleWidth(text: string): number {
	const plain = stripTerminalSequences(text);
	let total = 0;
	for (const { segment } of graphemeSegmenter.segment(plain)) {
		total += graphemeWidth(segment);
	}
	return total;
}

/**
 * 将含 ANSI 控制序列的单行字符串拆分为有序的 `AnsiToken` 列表，
 * 保证后续截断与折行逻辑绝不会从 ANSI 序列中间劈开。
 */
export function tokenizeAnsi(text: string): AnsiToken[] {
	const tokens: AnsiToken[] = [];
	let i = 0;
	let plainStart = 0;

	const flushPlain = (end: number) => {
		if (end <= plainStart) return;
		const slice = text.slice(plainStart, end);
		for (const { segment } of graphemeSegmenter.segment(slice)) {
			tokens.push({
				type: "grapheme",
				value: segment,
				width: graphemeWidth(segment),
			});
		}
	};

	while (i < text.length) {
		// 0x1b（十进制 27，写作 \x1b）是 ASCII ESC 转义字节，所有 ANSI 控制序列都由它开头。
		if (text.charCodeAt(i) !== 0x1b) {
			i += 1;
			continue;
		}

		flushPlain(i);
		const next = text[i + 1];
		if (next === "[") {
			// CSI（Control Sequence Introducer）序列：格式为 \x1b[ <参数> <终结字节 0x40..0x7e，如 m/H/K/J>。
			let end = i + 2;
			while (end < text.length) {
				const code = text.charCodeAt(end);
				end += 1;
				if (code >= 0x40 && code <= 0x7e) break;
			}
			tokens.push({ type: "ansi", value: text.slice(i, end) });
			i = end;
			plainStart = i;
		} else if (next === "]") {
			// OSC（Operating System Command）序列：如超链接或窗口标题，格式为 \x1b] ... 以 BEL(\x07) 或 ST(\x1b\) 结束。
			let end = i + 2;
			while (end < text.length) {
				const code = text.charCodeAt(end);
				if (code === 0x07) {
					end += 1;
					break;
				}
				if (code === 0x1b && text[end + 1] === "\\") {
					end += 2;
					break;
				}
				end += 1;
			}
			tokens.push({ type: "ansi", value: text.slice(i, end) });
			i = end;
			plainStart = i;
		} else {
			// 其他双字节 ESC 序列。
			const end = Math.min(text.length, i + 2);
			tokens.push({ type: "ansi", value: text.slice(i, end) });
			i = end;
			plainStart = i;
		}
	}

	flushPlain(text.length);
	return tokens;
}

/**
 * 判断一条 ANSI 序列是否为样式重置（`\x1b[0m` 或 `\x1b[m`），
 * 便于折行时追踪跨行仍需延续的活跃样式。
 */
export function isAnsiReset(seq: string): boolean {
	return seq === "\x1b[0m" || seq === "\x1b[m";
}

/**
 * 按终端可见列宽单行截断文本，超出 `maxWidth` 时追加省略号（默认 `"..."`）。
 * 保留前缀 ANSI 样式，并在发生截断且含 ANSI 样式时补上重置序列 `ANSI_RESET`，避免样式泄漏到后续内容。
 * @param text 原始单行文本（可包含 ANSI 样式与宽字符）。
 * @param maxWidth 允许的最大显示列宽。
 * @param ellipsis 超宽时追加的省略号，默认 `"..."`。
 */
export function truncateToWidth(text: string, maxWidth: number, ellipsis = "..."): string {
	// 1. 边界处理：
	//    - maxWidth <= 0 时返回 ""；
	//    - 若 visibleWidth(text) <= maxWidth，直接原样返回 text；
	//    - 计算 ellipsisWidth = visibleWidth(ellipsis)，若 maxWidth <= ellipsisWidth，
	//      则从 ellipsis 自身截取不超过 maxWidth 的前缀（不超出 maxWidth）直接返回。
	if (maxWidth <= 0) return "";
	if (visibleWidth(text) <= maxWidth) return text;

	const ellipsisWidth = visibleWidth(ellipsis);
	if (maxWidth <= ellipsisWidth) {
		let short = "";
		let used = 0;
		for (const token of tokenizeAnsi(ellipsis)) {
			if (token.type !== "grapheme") continue;
			if (used + token.width > maxWidth) break;
			short += token.value;
			used += token.width;
		}
		return short;
	}

	// 2. 用 tokenizeAnsi(text) 遍历所有片段，目标主体预算为 budget = maxWidth - ellipsisWidth：
	//    - 遇到 ansi token：原样拼入输出，并记录 hasAnsi = true；
	//    - 遇到 grapheme token：若 used + token.width > budget 则停止；否则拼入并累加 used。
	const budget = maxWidth - ellipsisWidth;
	let out = "";
	let used = 0;
	let hasAnsi = false;

	for (const token of tokenizeAnsi(text)) {
		if (token.type === "ansi") {
			out += token.value;
			hasAnsi = true;
			continue;
		}
		if (used + token.width > budget) break;
		out += token.value;
		used += token.width;
	}

	// 3. 拼上 ellipsis；若 hasAnsi 为 true，在末尾补上 ANSI_RESET 防止颜色泄漏。
	return hasAnsi ? `${out}${ellipsis}${ANSI_RESET}` : `${out}${ellipsis}`;
}

/**
 * 按指定终端列宽对文本自动折行，并正确保留跨行的 ANSI 样式。
 * 遇到显式换行符 `\n` 时强制分段；每段超宽时按字素簇列宽切分，确保返回的每一行 `visibleWidth(line) <= width`。
 * @param text 原始文本（可包含 `\n`、中文宽字符、Emoji 与 ANSI 样式）。
 * @param width 目标最大显示列宽。
 */
export function wrapTextWithAnsi(text: string, width: number): string[] {
	// 1. 若 width <= 0 返回 [""]；按 /\r?\n/ 把 text 拆成多个显式段落。
	if (width <= 0) return [""];
	const paragraphs = text.split(/\r?\n/);
	const lines: string[] = [];

	// 2. 维护跨行活跃样式数组 activeStyles: string[]，逐段用 tokenizeAnsi(paragraph) 遍历：
	//    - 若当前段落为空，直接向结果推入 ""；
	//    - 遇到 ansi token：拼入当前行，并更新 activeStyles（若 isAnsiReset(token.value) 则清空，否则追加）；
	//    - 遇到 grapheme token：
	//      * 若当前行已有内容（currentWidth > 0）且 currentWidth + token.width > width：
	//        结束当前行（若 activeStyles 非空则行尾补 ANSI_RESET），推入结果，
	//        新起一行并先写入 activeStyles.join("") 延续样式，重置 currentWidth = 0；
	//      * 将 token.value 拼入当前行并累加 currentWidth。
	let activeStyles: string[] = [];

	for (const paragraph of paragraphs) {
		if (paragraph.length === 0) {
			lines.push("");
			continue;
		}

		let currentLine = activeStyles.join("");
		let currentWidth = 0;

		for (const token of tokenizeAnsi(paragraph)) {
			if (token.type === "ansi") {
				currentLine += token.value;
				if (isAnsiReset(token.value)) {
					activeStyles = [];
				} else {
					activeStyles.push(token.value);
				}
				continue;
			}

			if (currentWidth > 0 && currentWidth + token.width > width) {
				lines.push(activeStyles.length > 0 ? `${currentLine}${ANSI_RESET}` : currentLine);
				currentLine = activeStyles.join("");
				currentWidth = 0;
			}

			currentLine += token.value;
			currentWidth += token.width;
		}

		// 3. 段落结束时若 activeStyles 非空且当前行有内容，补上 ANSI_RESET 后推入结果。
		lines.push(
			activeStyles.length > 0 && currentWidth > 0 ? `${currentLine}${ANSI_RESET}` : currentLine,
		);
	}

	return lines;
}
