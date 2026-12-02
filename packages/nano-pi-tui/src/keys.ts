/**
 * `nano-pi-tui` 支持的常用按键标识符。
 * 与官方 `@earendil-works/pi-tui` 的 `KeyId` 相比：省略了 Kitty 键盘协议（CSI u）、
 * `Alt` 组合键、功能键 `F1`–`F12` 及按键释放/连发事件，保留最简 Agent TUI 必需的控制键与导航键。
 */
export type KeyId =
	| "ctrl+a"
	| "ctrl+c"
	| "ctrl+e"
	| "escape"
	| "enter"
	| "backspace"
	| "delete"
	| "left"
	| "right"
	| "up"
	| "down"
	| "home"
	| "end"
	| "pageUp"
	| "pageDown";

/**
 * 原始终端按键序列到 `KeyId` 的对照表（每个序列均对应标准 VT100 / xterm 原始模式字节）：
 * - `\x01`：Ctrl+A（ASCII SOH，字母 A 在字母表排第 1）
 * - `\x03`：Ctrl+C（ASCII ETX，原始模式下不再触发 SIGINT，而是作为字节传入）
 * - `\x05`：Ctrl+E（ASCII ENQ，字母 E 排第 5）
 * - `\x1b`：Escape（ASCII ESC，单独按下时为单字节 `0x1b`）
 * - `\r` / `\n`：Enter（CR 回车 / LF 换行）
 * - `\x7f` / `\b`：Backspace（现代终端多发 DEL `\x7f`，部分终端发 BS `\x08` 即 `\b`）
 * - `\x1b[3~`：Delete（VT 扩展功能键 CSI 3~）
 * - `\x1b[A` / `\x1b[B` / `\x1b[C` / `\x1b[D`：上 / 下 / 右 / 左方向键（CSI A/B/C/D）
 * - `\x1b[H` / `\x1b[1~` / `\x1bOH`：Home（不同终端的 CSI / SS3 变体）
 * - `\x1b[F` / `\x1b[4~` / `\x1bOF`：End（不同终端的 CSI / SS3 变体）
 * - `\x1b[5~` / `\x1b[6~`：PageUp / PageDown（CSI 5~ / CSI 6~）
 */
const KEY_SEQUENCES: Record<KeyId, readonly string[]> = {
	"ctrl+a": ["\x01"],
	"ctrl+c": ["\x03"],
	"ctrl+e": ["\x05"],
	escape: ["\x1b"],
	enter: ["\r", "\n"],
	backspace: ["\x7f", "\b"],
	delete: ["\x1b[3~"],
	up: ["\x1b[A"],
	down: ["\x1b[B"],
	right: ["\x1b[C"],
	left: ["\x1b[D"],
	home: ["\x1b[H", "\x1b[1~", "\x1bOH"],
	end: ["\x1b[F", "\x1b[4~", "\x1bOF"],
	pageUp: ["\x1b[5~"],
	pageDown: ["\x1b[6~"],
};

/**
 * 判断来自终端的原始按键数据 `data` 是否匹配指定的 `keyId`。
 * @param data `Terminal` 传来的原始 UTF-8 按键片段。
 * @param keyId 目标按键标识符（如 `"ctrl+c"`、`"escape"`、`"pageUp"`）。
 */
export function matchesKey(data: string, keyId: KeyId): boolean {
	// 1. 从 KEY_SEQUENCES[keyId] 取出该按键对应的所有原始终端序列；
	// 2. 判断 data 是否精确等于其中任意一条序列（返回 boolean）。
	return KEY_SEQUENCES[keyId].includes(data);
}

/**
 * SGR 扩展鼠标序列前缀（`\x1b[<`）：
 * 开启 `\x1b[?1000h\x1b[?1006h` 后，终端会把鼠标按下、释放与滚轮编码为 `\x1b[<btn;col;rowM`（或 `m`）。
 */
export const SGR_MOUSE_PREFIX = "\x1b[<";

/** 判断原始输入片段是否为 SGR 鼠标事件序列（用于消费非滚轮鼠标点击，避免误落入输入框）。 */
export function isSgrMouseSequence(data: string): boolean {
	return data.startsWith(SGR_MOUSE_PREFIX);
}

/**
 * 解析 SGR 鼠标滚轮事件，返回累计滚动刻度（负数向上滚，正数向下滚，`0` 表示不含滚轮事件）：
 * - `btn === 64`（`\x1b[<64;col;rowM`）：滚轮向上，累计 `-1`；
 * - `btn === 65`（`\x1b[<65;col;rowM`）：滚轮向下，累计 `+1`；
 * - 若单次 `data` 粘包了多个 SGR 滚轮序列，逐条扫描并累加结果。
 * 与官方 `@earendil-works/pi-tui` 相比：省略了鼠标点击/拖拽坐标分发与自动加速滚轮，只保留历史翻页所需的滚轮方向累计。
 */
export function parseSgrWheel(data: string): number {
	// 1. 若 !data.includes(SGR_MOUSE_PREFIX) 直接返回 0；
	if (!data.includes(SGR_MOUSE_PREFIX)) return 0;

	// 2. 用 pos = data.indexOf(SGR_MOUSE_PREFIX, offset) 循环扫描所有 SGR 序列，
	//    对 prefix 之后的子串用 /^(\d+);(\d+);(\d+)([Mm])/ 匹配按钮编号 btn：
	//    - btn === 64（滚轮向上）使 delta -= 1；
	//    - btn === 65（滚轮向下）使 delta += 1；
	//    推进 offset 到当前序列末尾继续扫描，最终返回 delta。
	let delta = 0;
	let offset = 0;
	while (offset < data.length) {
		const pos = data.indexOf(SGR_MOUSE_PREFIX, offset);
		if (pos === -1) break;
		const rest = data.slice(pos + SGR_MOUSE_PREFIX.length);
		const match = /^(\d+);(\d+);(\d+)([Mm])/.exec(rest);
		if (!match) {
			offset = pos + SGR_MOUSE_PREFIX.length;
			continue;
		}
		const btn = Number(match[1]);
		if (btn === 64) delta -= 1;
		else if (btn === 65) delta += 1;
		offset = pos + SGR_MOUSE_PREFIX.length + match[0].length;
	}
	return delta;
}
