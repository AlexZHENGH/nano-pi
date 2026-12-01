import { createSignal, For, Show } from "solid-js";
import { type AgentDemoResult, runAgentPromptDemo } from "../demos/agent-prompt.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 模拟两轮有状态 Agent 对话，并在结束后展示事件序列与累积的消息状态。 */
export default function PiAgentDemo() {
	const [result, setResult] = createSignal<AgentDemoResult>();

	return (
		<TerminalDemo
			label="Agent 多轮流式对话演示"
			height="15rem"
			run={async (writeLine, write) => {
				setResult(undefined);
				const demoResult = await runAgentPromptDemo(writeLine, write);
				setResult(demoResult);
			}}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看事件序列与 agent.state.messages</summary>
					<Show when={result()} fallback={<p>{isRunning() ? "示例运行中…" : "请先运行示例。"}</p>}>
						{(data) => (
							<>
								<For each={data().turns}>
									{(turn, index) => (
										<>
											<p>
												第 {index() + 1} 轮（<code>{turn.prompt}</code>）触发的事件：
											</p>
											<pre>
												<code>{turn.eventTypes.join(" -> ")}</code>
											</pre>
										</>
									)}
								</For>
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
