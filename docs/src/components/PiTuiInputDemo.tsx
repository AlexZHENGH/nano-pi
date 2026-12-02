import type { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { createSignal, onCleanup, onMount, Show } from "solid-js";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const TITLE = "nano-pi · 交互输入与快捷键演示";
const PLACEHOLDER = "输入内容后按 Enter 提交（Escape 取消，Ctrl+C 退出）";

/** 计算单个字符在等宽终端中的显示列宽（常见全角 / 中日韩字符占 2 列）。 */
function charWidth(ch: string): number {
	const code = ch.codePointAt(0) ?? 0;
	if (
		(code >= 0x1100 && code <= 0x115f) ||
		(code >= 0x2e80 && code <= 0xa4cf) ||
		(code >= 0xac00 && code <= 0xd7a3) ||
		(code >= 0xf900 && code <= 0xfaff) ||
		(code >= 0xfe10 && code <= 0xfe6f) ||
		(code >= 0xff00 && code <= 0xff60) ||
		(code >= 0xffe0 && code <= 0xffe6)
	) {
		return 2;
	}
	return 1;
}

/** 计算字符串的终端显示总列宽。 */
function displayWidth(text: string): number {
	let width = 0;
	for (const ch of text) {
		width += charWidth(ch);
	}
	return width;
}

/** 按最大列宽单行截断文本，超出时追加省略号。 */
function truncateLine(text: string, maxWidth: number): string {
	if (maxWidth <= 0) return "";
	if (displayWidth(text) <= maxWidth) return text;
	if (maxWidth <= 3) return ".".repeat(maxWidth);
	let result = "";
	let used = 0;
	for (const ch of text) {
		const w = charWidth(ch);
		if (used + w > maxWidth - 3) break;
		result += ch;
		used += w;
	}
	return `${result}...`;
}

/**
 * 6.2 交互式终端演示：重现备用屏全屏布局（顶部固定标题、中间可滚动消息区、
 * 底部固定加载指示 / 带置灰占位符的输入框 / 状态栏），支持直接输入、Enter 提交、
 * 运行期按 Escape 取消与 Ctrl+C 重置。
 */
export default function PiTuiInputDemo() {
	let host!: HTMLDivElement;
	let terminal: Terminal | undefined;
	const [isReady, setIsReady] = createSignal(false);
	const [error, setError] = createSignal("");

	onMount(() => {
		let disposed = false;
		let observer: ResizeObserver | undefined;
		let spinnerTimer: ReturnType<typeof setInterval> | undefined;
		let taskTimer: ReturnType<typeof setTimeout> | undefined;

		let messages: string[] = [];
		let buffer = "";
		let busy = false;
		let frameIndex = 0;

		const clearTimers = () => {
			if (spinnerTimer) {
				clearInterval(spinnerTimer);
				spinnerTimer = undefined;
			}
			if (taskTimer) {
				clearTimeout(taskTimer);
				taskTimer = undefined;
			}
		};

		// 按当前终端宽高渲染全屏视口：顶栏固定在第 1 行，底栏（Loader + Input + 状态栏）钉在视口底部，
		// 中间消息区按剩余高度自动跟随最新消息。
		const renderFrame = () => {
			if (!terminal) return;
			const cols = Math.max(20, terminal.cols);
			const rows = Math.max(6, terminal.rows);

			const dockLines: string[] = [];
			if (busy) {
				dockLines.push(truncateLine(`${SPINNER_FRAMES[frameIndex]} 处理中...`, cols));
			}
			const promptPrefix = "> ";
			const maxInputWidth = Math.max(1, cols - displayWidth(promptPrefix));
			let inputLine: string;
			let cursorCol: number;
			if (buffer.length === 0) {
				const hint = truncateLine(PLACEHOLDER, maxInputWidth);
				inputLine = `${promptPrefix}\x1b[2m${hint}\x1b[0m`;
				cursorCol = displayWidth(promptPrefix) + 1;
			} else {
				const visibleInput = truncateLine(buffer, maxInputWidth);
				inputLine = `${promptPrefix}${visibleInput}`;
				cursorCol = Math.min(cols, displayWidth(promptPrefix) + displayWidth(visibleInput) + 1);
			}
			const inputDockOffset = dockLines.length;
			dockLines.push(inputLine);
			dockLines.push(truncateLine(busy ? "状态：处理中（按 Escape 取消）" : "状态：空闲", cols));

			// 顶栏（1 行）+ 上间隔（1 行）+ 中间消息区 + 下间隔（1 行）+ 底部停靠区。
			const scrollHeight = Math.max(1, rows - dockLines.length - 3);
			const visibleMessages = messages.slice(-scrollHeight).map((msg) => truncateLine(msg, cols));

			const screenLines: string[] = Array.from({ length: rows }, () => "");
			screenLines[0] = truncateLine(TITLE, cols);
			for (let i = 0; i < visibleMessages.length; i += 1) {
				screenLines[2 + i] = visibleMessages[i];
			}
			const dockStartRow = rows - dockLines.length;
			for (let i = 0; i < dockLines.length; i += 1) {
				screenLines[dockStartRow + i] = dockLines[i];
			}

			const inputRow = dockStartRow + inputDockOffset + 1;
			let out = "\x1b[?2026h\x1b[?25l";
			for (let r = 0; r < rows; r += 1) {
				out += `\x1b[${r + 1};1H\x1b[2K${screenLines[r]}`;
			}
			out += `\x1b[${inputRow};${cursorCol}H\x1b[?25h\x1b[?2026l`;
			terminal.write(out);
		};

		const resetScreen = () => {
			clearTimers();
			busy = false;
			buffer = "";
			messages = [];
			renderFrame();
		};

		onCleanup(() => {
			disposed = true;
			clearTimers();
			observer?.disconnect();
			terminal?.dispose();
			terminal = undefined;
		});

		void Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")])
			.then(([{ Terminal }, { FitAddon }]) => {
				if (disposed) return;

				const fit = new FitAddon();
				terminal = new Terminal({
					disableStdin: false,
					cursorBlink: true,
					fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
					fontSize: 14,
					theme: { background: "#111d19", foreground: "#f2f7f3" },
				});
				terminal.loadAddon(fit);
				terminal.open(host);
				observer = new ResizeObserver(() => {
					fit.fit();
					renderFrame();
				});
				observer.observe(host);
				fit.fit();
				resetScreen();

				terminal.onData((data) => {
					// Ctrl+C：停止当前任务并重置演示画面。
					if (data === "\x03") {
						resetScreen();
						return;
					}
					// Escape：仅在任务运行中取消并恢复空闲状态。
					if (data === "\x1b") {
						if (!busy) return;
						clearTimers();
						busy = false;
						messages.push("[System] 已取消当前任务");
						renderFrame();
						return;
					}
					if (busy) return;

					if (data === "\r") {
						const text = buffer.trim();
						if (!text) return;
						buffer = "";
						busy = true;
						frameIndex = 0;
						messages.push(`[User] ${text}`);
						renderFrame();

						spinnerTimer = setInterval(() => {
							frameIndex = (frameIndex + 1) % SPINNER_FRAMES.length;
							renderFrame();
						}, 80);
						taskTimer = setTimeout(() => {
							clearTimers();
							busy = false;
							messages.push(`[Assistant] 已处理：${text}`);
							renderFrame();
						}, 1200);
						return;
					}

					// Backspace（DEL 或 BS）
					if (data === "\x7f" || data === "\b") {
						if (buffer.length > 0) {
							buffer = [...buffer].slice(0, -1).join("");
							renderFrame();
						}
						return;
					}

					// 忽略其他控制序列，仅接收可见字符。
					if (data >= " ") {
						buffer += data;
						renderFrame();
					}
				});

				setIsReady(true);
			})
			.catch(() => {
				if (!disposed) setError("终端加载失败，请刷新页面重试。");
			});
	});

	return (
		<section class="terminal-demo" aria-label="交互输入与快捷键演示">
			<section class="terminal-screen" style={{ height: "14rem" }} aria-label="交互终端">
				{/* FitAddon 会读取挂载容器的 clientHeight（含 padding），用无内边距的内层容器避免末行被裁切。 */}
				<div ref={host} style={{ width: "100%", height: "100%" }} />
			</section>
			<Show when={!isReady() && !error()}>
				<p class="terminal-hint">正在初始化交互终端…</p>
			</Show>
			<Show when={error()}>
				<p class="terminal-error">{error()}</p>
			</Show>
		</section>
	);
}
