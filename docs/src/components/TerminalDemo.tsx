import type { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { type Accessor, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";

/** 终端演示的单个执行动作。 */
export type TerminalDemoAction = {
	label: string;
	run: (writeLine: (line: string) => void, write: (text: string) => void) => Promise<void>;
};

/** 网页终端的标签、交互和附加内容。 */
type Props = {
	label: string;
	/** 可选的终端显示高度（CSS 长度值，如 `"15rem"`），省略时沿用默认高度。 */
	height?: string;
	/** 单按钮模式下的运行函数；与 `actions` 二选一。 */
	run?: (writeLine: (line: string) => void, write: (text: string) => void) => Promise<void>;
	/** 多按钮模式下的运行动作列表；提供时覆盖默认的单按钮。 */
	actions?: TerminalDemoAction[];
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
	const [activeAction, setActiveAction] = createSignal<string>();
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

	/** 执行指定演示动作，把输出写入网页终端。 */
	async function execute(action: TerminalDemoAction) {
		if (!terminal || isRunning()) return;

		setIsRunning(true);
		setActiveAction(action.label);
		const output = terminal;
		try {
			// 让终端先处理上一轮排队的输出，再清屏并写入本轮内容。
			output.write("\x1bc");
			await action.run(
				(line) => output.writeln(line),
				(text) => output.write(text),
			);
		} catch {
			terminal?.writeln("示例运行失败，请重试。");
		} finally {
			setActiveAction(undefined);
			setIsRunning(false);
		}
	}

	/** 归一化按钮列表：未传入 `actions` 时回退到默认的单个“运行示例”按钮。 */
	const resolvedActions = (): TerminalDemoAction[] => {
		if (props.actions && props.actions.length > 0) return props.actions;
		if (props.run) return [{ label: "运行示例", run: props.run }];
		return [];
	};

	/** 多按钮模式下显示具体任务名，单按钮模式下仅显示“运行中…”。 */
	const runningStatus = (): string => {
		const label = activeAction();
		if (!isRunning() || !label) return "";
		return resolvedActions().length > 1 ? `运行中：${label}…` : "运行中…";
	};

	return (
		<section class="terminal-demo" aria-label={props.label}>
			<div class="terminal-actions">
				<For each={resolvedActions()}>
					{(action) => (
						<button
							type="button"
							classList={{
								"is-active": isRunning() && activeAction() === action.label,
							}}
							disabled={!isReady() || isRunning()}
							onClick={() => void execute(action)}
						>
							{action.label}
						</button>
					)}
				</For>
				<Show when={runningStatus()}>
					{(status) => (
						<output class="terminal-status" aria-live="polite">
							{status()}
						</output>
					)}
				</Show>
			</div>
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
