import { createSignal, Show } from "solid-js";
import {
	type HarnessCodingWebSnapshot,
	runHarnessCodingWebDemo,
} from "../demos/nano-pi-durable-harness.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 15.3 的 Harness 对话执行、CodingTools 文件修改 diff 与 beforeTool 安全守卫。 */
export default function NanoPiDurableHarnessDemo() {
	const [snapshot, setSnapshot] = createSignal<HarnessCodingWebSnapshot>();

	return (
		<TerminalDemo
			label="Coding Agent 与安全守卫演示"
			height="19rem"
			actions={[
				{
					label: "运行编码任务与守卫拦截",
					run: async (writeLine, write) => {
						setSnapshot(undefined);
						await runHarnessCodingWebDemo(writeLine, write, setSnapshot);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看工作区文件 Diff 与守卫审计</summary>
					<Show
						when={snapshot()}
						fallback={<p>{isRunning() ? "正在执行编码任务…" : "请先运行上方演示。"}</p>}
					>
						{(current) => (
							<>
								<p>{current().title}</p>
								<pre>
									<code>{current().diff}</code>
								</pre>
								<pre>
									<code>{JSON.stringify(current().toolResults, null, 2)}</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
