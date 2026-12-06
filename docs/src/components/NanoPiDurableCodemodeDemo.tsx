import { createSignal, Show } from "solid-js";
import { type CodemodeWebSnapshot, runCodemodeWebDemo } from "../demos/nano-pi-durable-codemode.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 15.4 的 pi-codemode QuickJS 沙箱批量巡检、守卫桥接与 CodemodeStoreDoc 持久化。 */
export default function NanoPiDurableCodemodeDemo() {
	const [snapshot, setSnapshot] = createSignal<CodemodeWebSnapshot>();

	return (
		<TerminalDemo
			label="pi-codemode 沙箱批量巡检演示"
			height="19rem"
			actions={[
				{
					label: "运行沙箱批量巡检与修复",
					run: async (writeLine, write) => {
						setSnapshot(undefined);
						await runCodemodeWebDemo(writeLine, write, setSnapshot);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看嵌套调用审计、持久化 Store 与 Diff</summary>
					<Show
						when={snapshot()}
						fallback={<p>{isRunning() ? "正在 QuickJS 沙箱中执行脚本…" : "请先运行上方演示。"}</p>}
					>
						{(current) => (
							<>
								<p>{current().title}</p>
								<pre>
									<code>{current().diff}</code>
								</pre>
								<pre>
									<code>{JSON.stringify(current().store, null, 2)}</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
