import { createSignal, Show } from "solid-js";
import { type KernelWebSnapshot, runKernelWebDemo } from "../demos/nano-pi-durable-kernel.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 15.1 的 Session 单调提交线、对话分叉血缘与 rewindable 文档回溯。 */
export default function NanoPiDurableKernelDemo() {
	const [snapshot, setSnapshot] = createSignal<KernelWebSnapshot>();

	return (
		<TerminalDemo
			label="持久化内核演示"
			height="16rem"
			actions={[
				{
					label: "运行提交线与分叉",
					run: async (writeLine) => {
						setSnapshot(undefined);
						await runKernelWebDemo(writeLine, setSnapshot);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看提交线与分支快照</summary>
					<Show
						when={snapshot()}
						fallback={<p>{isRunning() ? "正在执行事务提交…" : "请先运行上方演示。"}</p>}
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
