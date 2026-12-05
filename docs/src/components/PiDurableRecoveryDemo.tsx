import { createSignal, Show } from "solid-js";
import {
	type RecoveryWebState,
	runDurableBusyControlWebDemo,
	runDurableSqliteRecoveryWebDemo,
} from "../demos/pi-durable-recovery.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 14.4 的 SQLite 重启恢复与忙碌对话控制。 */
export default function PiDurableRecoveryDemo() {
	const [state, setState] = createSignal<RecoveryWebState>();

	return (
		<TerminalDemo
			label="SQLite 恢复与忙碌对话控制演示"
			height="15rem"
			actions={[
				{
					label: "SQLite 重启恢复",
					run: async (writeLine) => {
						setState(undefined);
						await runDurableSqliteRecoveryWebDemo(writeLine, setState);
					},
				},
				{
					label: "忙碌控制与 Reset",
					run: async (writeLine) => {
						setState(undefined);
						await runDurableBusyControlWebDemo(writeLine, setState);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details" open>
					<summary>实时观测：持久化状态与队列快照</summary>
					<Show
						when={state()}
						fallback={<p>{isRunning() ? "执行中…" : "点击上方按钮运行恢复与控制演示。"}</p>}
					>
						{(current) => (
							<>
								<p>{current().title}</p>
								<pre>
									<code>{JSON.stringify(current().snapshot, null, 2)}</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
