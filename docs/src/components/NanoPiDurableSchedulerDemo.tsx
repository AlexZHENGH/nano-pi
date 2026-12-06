import { createSignal, Show } from "solid-js";
import {
	runSchedulerWebDemo,
	type SchedulerWebSnapshot,
} from "../demos/nano-pi-durable-scheduler.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 15.2 的持久化任务状态机调度、watchTaskGraph 与 ownership 级联取消。 */
export default function NanoPiDurableSchedulerDemo() {
	const [snapshot, setSnapshot] = createSignal<SchedulerWebSnapshot>();

	return (
		<TerminalDemo
			label="任务状态机调度器演示"
			height="17rem"
			actions={[
				{
					label: "运行巡检任务图与竞速取消",
					run: async (writeLine) => {
						setSnapshot(undefined);
						await runSchedulerWebDemo(writeLine, setSnapshot);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看任务图汇总结果</summary>
					<Show
						when={snapshot()}
						fallback={<p>{isRunning() ? "正在调度持久化任务…" : "请先运行上方演示。"}</p>}
					>
						{(current) => (
							<>
								<p>{current().title}</p>
								<pre>
									<code>{JSON.stringify(current(), null, 2)}</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
