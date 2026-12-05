import { createSignal, Show } from "solid-js";
import {
	type ExtensionsWebState,
	runDurableExtensionsWebDemo,
	runDurableToolGuardWebDemo,
} from "../demos/pi-durable-extensions.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 14.3 的扩展工具写入自定义文档与 beforeTool 安全守卫拦截。 */
export default function PiDurableExtensionsDemo() {
	const [state, setState] = createSignal<ExtensionsWebState>();

	return (
		<TerminalDemo
			label="扩展工具、自定义文档与守卫拦截演示"
			height="15rem"
			actions={[
				{
					label: "工具写入自定义文档",
					run: async (writeLine, write) => {
						setState(undefined);
						await runDurableExtensionsWebDemo(writeLine, write, setState);
					},
				},
				{
					label: "守卫拦截高危工具",
					run: async (writeLine, write) => {
						setState(undefined);
						await runDurableToolGuardWebDemo(writeLine, write, setState);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details" open>
					<summary>实时观测：TodoDoc (app.todo) 与工具结果</summary>
					<Show
						when={state()}
						fallback={<p>{isRunning() ? "执行中…" : "点击上方按钮运行扩展演示。"}</p>}
					>
						{(current) => (
							<>
								<p>{current().title}</p>
								<pre>
									<code>
										{JSON.stringify(
											{ todoDoc: { items: current().todos }, toolLog: current().toolLog },
											null,
											2,
										)}
									</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
