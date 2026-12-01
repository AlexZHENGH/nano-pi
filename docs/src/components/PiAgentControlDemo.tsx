import { createSignal, Show } from "solid-js";
import { type AgentControlDemoResult, runAgentControlDemo } from "../demos/agent-control.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 beforeToolCall 拦截、afterToolCall 审计与 followUp 队列自动续跑。 */
export default function PiAgentControlDemo() {
	const [result, setResult] = createSignal<AgentControlDemoResult>();

	return (
		<TerminalDemo
			label="受控 Agent 拦截与队列演示"
			height="15rem"
			run={async (writeLine, write) => {
				setResult(undefined);
				const demoResult = await runAgentControlDemo(writeLine, write);
				setResult(demoResult);
			}}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看审计记录与 agent.state.messages</summary>
					<Show when={result()} fallback={<p>{isRunning() ? "示例运行中…" : "请先运行示例。"}</p>}>
						{(data) => (
							<>
								<p>
									<code>afterToolCall</code> 审计记录：
								</p>
								<pre>
									<code>{JSON.stringify(data().auditLogs, null, 2)}</code>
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
