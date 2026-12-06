import { createSignal, Show } from "solid-js";
import {
	type CompactionWebState,
	runDurableCompactionWebDemo,
	runDurableOverflowWebDemo,
} from "../demos/pi-durable-compaction.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 14.6 的后台阈值压缩、忙碌期手动 compact() 与上下文溢出自动恢复。 */
export default function PiDurableCompactionDemo() {
	const [state, setState] = createSignal<CompactionWebState>();

	return (
		<TerminalDemo
			label="持久化上下文压缩与溢出恢复演示"
			height="15rem"
			actions={[
				{
					label: "后台阈值与手动压缩",
					run: async (writeLine) => {
						setState(undefined);
						await runDurableCompactionWebDemo(writeLine, setState);
					},
				},
				{
					label: "上下文溢出自动恢复",
					run: async (writeLine) => {
						setState(undefined);
						await runDurableOverflowWebDemo(writeLine, setState);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details" open>
					<summary>实时观测：压缩状态与上下文视角</summary>
					<Show
						when={state()}
						fallback={<p>{isRunning() ? "运行中…" : "点击上方按钮查看压缩与溢出恢复过程。"}</p>}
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
