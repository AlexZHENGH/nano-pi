import { createSignal, Show } from "solid-js";
import {
	type HarnessWebSnapshot,
	runDurableConversationForkWebDemo,
	runDurableHarnessBasicsWebDemo,
} from "../demos/pi-durable-harness.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 14.1 的 Harness 提交观测与分叉隔离，并在下方实时展示已落盘转录本。 */
export default function PiDurableHarnessDemo() {
	const [snapshot, setSnapshot] = createSignal<HarnessWebSnapshot>();

	return (
		<TerminalDemo
			label="Harness 提交与分叉演示"
			height="15rem"
			actions={[
				{
					label: "提交与增量监听",
					run: async (writeLine) => {
						setSnapshot(undefined);
						await runDurableHarnessBasicsWebDemo(writeLine, setSnapshot);
					},
				},
				{
					label: "从回答处分叉",
					run: async (writeLine) => {
						setSnapshot(undefined);
						await runDurableConversationForkWebDemo(writeLine, setSnapshot);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看已落盘转录本快照</summary>
					<Show
						when={snapshot()}
						fallback={<p>{isRunning() ? "正在提交并落盘…" : "请先运行上方演示。"}</p>}
					>
						{(current) => (
							<>
								<p>{current().title}</p>
								<pre>
									<code>{JSON.stringify(current().entries, null, 2)}</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
