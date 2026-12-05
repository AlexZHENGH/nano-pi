import { createSignal, Show } from "solid-js";
import {
	runDurableTaskGraphWebDemo,
	runDurableTelemetryWebDemo,
	type TaskGraphWebState,
} from "../demos/pi-durable-task-graph.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 14.5 的持久化父子任务图与内置 content-free 遥测树。 */
export default function PiDurableTaskGraphDemo() {
	const [state, setState] = createSignal<TaskGraphWebState>();

	return (
		<TerminalDemo
			label="持久化任务图与内置遥测演示"
			height="15rem"
			actions={[
				{
					label: "父子任务图编排",
					run: async (writeLine) => {
						setState(undefined);
						await runDurableTaskGraphWebDemo(writeLine, setState);
					},
				},
				{
					label: "内置遥测 Trace 树",
					run: async (writeLine) => {
						setState(undefined);
						await runDurableTelemetryWebDemo(writeLine, setState);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details" open>
					<summary>实时观测：TaskGraph 节点与遥测摘要</summary>
					<Show
						when={state()}
						fallback={<p>{isRunning() ? "运行中…" : "点击上方按钮查看任务图与遥测输出。"}</p>}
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
