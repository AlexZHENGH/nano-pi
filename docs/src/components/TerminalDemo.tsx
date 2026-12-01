import type { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { type Accessor, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";

/** 网页终端的标签、交互和附加内容。 */
type Props = {
	label: string;
	/** 可选的终端显示高度（CSS 长度值，如 `"15rem"`），省略时沿用默认高度。 */
	height?: string;
	run: (writeLine: (line: string) => void, write: (text: string) => void) => Promise<void>;
	/** 终端下方的附加内容，可读取运行状态。 */
	children?: (isRunning: Accessor<boolean>) => JSX.Element;
};

/** 在网页终端运行课程示例。 */
export default function TerminalDemo(props: Props) {
	// 界面状态跟踪终端是否就绪，以及当前是否已有请求在跑。
	let host!: HTMLElement;
	let terminal: Terminal | undefined;
	const [isReady, setIsReady] = createSignal(false);
	const [isRunning, setIsRunning] = createSignal(false);
	const [error, setError] = createSignal("");

	// 挂载后加载浏览器终端，离开页面时释放观察器和终端。
	onMount(() => {
		let disposed = false;
		let observer: ResizeObserver | undefined;

		onCleanup(() => {
			disposed = true;
			observer?.disconnect();
			terminal?.dispose();
			terminal = undefined;
		});

		void Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")])
			.then(([{ Terminal }, { FitAddon }]) => {
				if (disposed) return;

				const fit = new FitAddon();
				terminal = new Terminal({
					disableStdin: true,
					screenReaderMode: true,
					fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
					fontSize: 14,
					theme: { background: "#111d19", foreground: "#f2f7f3" },
				});
				terminal.loadAddon(fit);
				terminal.open(host);
				observer = new ResizeObserver(() => fit.fit());
				observer.observe(host);
				fit.fit();
				setIsReady(true);
			})
			.catch(() => {
				if (!disposed) setError("终端加载失败，请刷新页面重试。");
			});
	});

	/** 执行当前演示，把输出写入网页终端。 */
	async function run() {
		if (!terminal || isRunning()) return;

		setIsRunning(true);
		const output = terminal;
		try {
			// 让终端先处理上一轮排队的输出，再清屏并写入本轮内容。
			output.write("\x1bc");
			await props.run(
				(line) => output.writeln(line),
				(text) => output.write(text),
			);
		} catch {
			terminal?.writeln("示例运行失败，请重试。");
		} finally {
			setIsRunning(false);
		}
	}

	return (
		<section class="terminal-demo" aria-label={props.label}>
			<button type="button" disabled={!isReady() || isRunning()} onClick={() => void run()}>
				{isRunning() ? "运行中…" : "运行示例"}
			</button>
			<section
				class="terminal-screen"
				style={props.height ? { height: props.height } : undefined}
				ref={host}
				aria-label="终端输出"
			/>
			{props.children?.(isRunning)}
			<Show when={error()}>
				<p role="alert">{error()}</p>
			</Show>
		</section>
	);
}
