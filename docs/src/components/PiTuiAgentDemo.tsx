import type { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { createSignal, onCleanup, onMount, Show } from "solid-js";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const TITLE = "nano-pi · Agent TUI";
const PLACEHOLDER = "输入消息按 Enter 发送（运行中可引导，Escape 中止，Ctrl+C 重置）";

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
 * 6.3 完整 Agent TUI 交互演示：重现备用屏全屏布局下的流式回复、
 * 工具卡片原地刷新、运行期引导提交（Steer）与 Escape 中止体验。
 */
export default function PiTuiAgentDemo() {
	let host!: HTMLDivElement;
	let terminal: Terminal | undefined;
	const [isReady, setIsReady] = createSignal(false);
	const [error, setError] = createSignal("");

	onMount(() => {
		let disposed = false;
		let observer: ResizeObserver | undefined;
		let spinnerTimer: ReturnType<typeof setInterval> | undefined;
		const stepTimers: ReturnType<typeof setTimeout>[] = [];

		let messages: string[] = [];
		let buffer = "";
		let streaming = false;
		let frameIndex = 0;
		let pendingSteer = "";

		const clearTimers = () => {
			if (spinnerTimer) {
				clearInterval(spinnerTimer);
				spinnerTimer = undefined;
			}
			while (stepTimers.length > 0) {
				const timer = stepTimers.pop();
				if (timer) clearTimeout(timer);
			}
		};

		const schedule = (fn: () => void, ms: number) => {
			const timer = setTimeout(fn, ms);
			stepTimers.push(timer);
		};

		const renderFrame = () => {
			if (!terminal) return;
			const cols = Math.max(20, terminal.cols);
			const rows = Math.max(8, terminal.rows);

			const dockLines: string[] = [];
			if (streaming) {
				dockLines.push(truncateLine(`${SPINNER_FRAMES[frameIndex]} 思考中...`, cols));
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
			dockLines.push(
				truncateLine(
					streaming
						? "状态：生成中（输入可引导，Escape 中止）"
						: "状态：空闲（输入问题体验流式回复与工具卡片）",
					cols,
				),
			);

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
			streaming = false;
			buffer = "";
			pendingSteer = "";
			messages = [];
			renderFrame();
		};

		const runAgentTurn = (userText: string) => {
			streaming = true;
			pendingSteer = "";
			frameIndex = 0;
			messages.push(`[User] ${userText}`);
			renderFrame();

			spinnerTimer = setInterval(() => {
				frameIndex = (frameIndex + 1) % SPINNER_FRAMES.length;
				renderFrame();
			}, 80);

			const skuMatch = userText.match(/[A-Za-z]+-\d+/);
			const sku = skuMatch ? skuMatch[0].toUpperCase() : "KB-75";

			// 模拟 tool_execution_start：挂载工具卡片。
			let toolLineIndex = -1;
			schedule(() => {
				if (!streaming) return;
				toolLineIndex = messages.length;
				messages.push(` [Tool] lookup_stock: 执行中...`);
				renderFrame();
			}, 300);

			// 模拟 tool_execution_update：原地刷新进度。
			schedule(() => {
				if (!streaming || toolLineIndex < 0) return;
				messages[toolLineIndex] = ` [Tool] lookup_stock: 正在查询 ${sku}...`;
				renderFrame();
			}, 750);

			// 模拟 tool_execution_end：原地刷新最终结果。
			schedule(() => {
				if (!streaming || toolLineIndex < 0) return;
				messages[toolLineIndex] = ` [Tool] lookup_stock: ${sku} 库存 12 件`;
				renderFrame();
			}, 1300);

			// 模拟助手流式文本增量（若运行期收到引导消息则融入回答）。
			schedule(() => {
				if (!streaming) return;
				const reply = pendingSteer
					? `已核实 ${sku} 当前库存 12 件，并按你的引导“${pendingSteer}”调整了说明。`
					: `已通过 lookup_stock 核实：${sku} 当前库存为 12 件，随时可以发货。`;
				const chunks = [...reply];
				const assistantLineIndex = messages.length;
				messages.push("[Assistant] ");
				renderFrame();

				chunks.forEach((ch, idx) => {
					schedule(
						() => {
							if (!streaming) return;
							messages[assistantLineIndex] += ch;
							if (idx === chunks.length - 1) {
								clearTimers();
								streaming = false;
							}
							renderFrame();
						},
						(idx + 1) * 35,
					);
				});
			}, 1550);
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
					if (data === "\x03") {
						resetScreen();
						return;
					}
					if (data === "\x1b") {
						if (!streaming) return;
						clearTimers();
						streaming = false;
						messages.push("[System] 已请求中止当前回复");
						renderFrame();
						return;
					}

					if (data === "\r") {
						const text = buffer.trim();
						if (!text) return;
						buffer = "";
						if (streaming) {
							pendingSteer = text;
							messages.push(`[Steer] ${text}`);
							renderFrame();
						} else {
							runAgentTurn(text);
						}
						return;
					}

					if (data === "\x7f" || data === "\b") {
						if (buffer.length > 0) {
							buffer = [...buffer].slice(0, -1).join("");
							renderFrame();
						}
						return;
					}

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
		<section class="terminal-demo" aria-label="Agent TUI 交互演示">
			<section class="terminal-screen" style={{ height: "16rem" }} aria-label="Agent 交互终端">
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
