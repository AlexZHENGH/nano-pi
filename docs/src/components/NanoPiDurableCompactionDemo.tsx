import { createSignal, Show } from "solid-js";
import {
	type NanoCompactionWebState,
	runNanoCompactionRecoveryWebDemo,
	runNanoCompactionWebDemo,
} from "../demos/nano-pi-durable-compaction.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 15.7 的三阶段 CompactionTask、工具配对保护、stale 冲突消解与 overflow 自动重试。 */
export default function NanoPiDurableCompactionDemo() {
	const [state, setState] = createSignal<NanoCompactionWebState>();

	return (
		<TerminalDemo
			label="手写持久化上下文压缩演示"
			height="15rem"
			actions={[
				{
					label: "三阶段 CompactionTask",
					run: async (writeLine) => {
						setState(undefined);
						await runNanoCompactionWebDemo(writeLine, setState);
					},
				},
				{
					label: "过时保护与溢出重试",
					run: async (writeLine) => {
						setState(undefined);
						await runNanoCompactionRecoveryWebDemo(writeLine, setState);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details" open>
					<summary>实时观测：任务检查点与落盘决策</summary>
					<Show
						when={state()}
						fallback={<p>{isRunning() ? "运行中…" : "点击上方按钮查看持久化压缩执行过程。"}</p>}
					>
						{(current) => (
							<>
								<p>{current().title}</p>
								<pre>
									<code>{JSON.stringify(current().payload, null, 2)}</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
