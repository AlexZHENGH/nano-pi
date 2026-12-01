import { createSignal, Show } from "solid-js";
import { type AgentToolDemoResult, runAgentToolDemo } from "../demos/agent-inventory.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示单次 prompt 触发工具执行与最终回答两个 Turn，并展示完整事件序列与状态。 */
export default function PiAgentToolDemo() {
	const [result, setResult] = createSignal<AgentToolDemoResult>();

	return (
		<TerminalDemo
			label="Agent 自动工具调用演示"
			height="13rem"
			run={async (writeLine, write) => {
				setResult(undefined);
				const demoResult = await runAgentToolDemo(writeLine, write);
				setResult(demoResult);
			}}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看完整事件序列与 agent.state.messages</summary>
					<Show when={result()} fallback={<p>{isRunning() ? "示例运行中…" : "请先运行示例。"}</p>}>
						{(data) => (
							<>
								<p>
									单次 <code>agent.prompt("{data().prompt}")</code> 触发的全部事件（共{" "}
									{data().eventTypes.length} 条）：
								</p>
								<pre>
									<code>{data().eventTypes.join("\n")}</code>
								</pre>
								<p>
									最终 <code>agent.state.messages</code>（共 {data().messages.length} 条）：
								</p>
								<pre>
									<code>{JSON.stringify(data().messages, null, 2)}</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
