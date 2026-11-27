import { runOpeningHoursDemo } from "hello-pi-ai/opening-hours-demo";
import { createSignal, For } from "solid-js";
import TerminalDemo from "./TerminalDemo.tsx";

/** 在网页终端演示一次工具查询，并保留相互对应的调用和结果。 */
export default function PiToolDemo() {
	const [exchanges, setExchanges] = createSignal<Awaited<ReturnType<typeof runOpeningHoursDemo>>>();

	return (
		<TerminalDemo
			label="图书馆开馆时间查询演示"
			run={async (writeLine) => {
				setExchanges(undefined);
				setExchanges(await runOpeningHoursDemo(writeLine, 12));
			}}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看工具调用和结果</summary>
					<For
						each={exchanges()}
						fallback={<p>{isRunning() ? "示例运行中…" : "请先运行示例。"}</p>}
					>
						{({ call, result }) => (
							<>
								<p>
									<code>toolCall</code>
								</p>
								<pre>
									<code>{JSON.stringify(call, null, 2)}</code>
								</pre>
								<p>
									<code>toolResult</code>
								</p>
								<pre>
									<code>{JSON.stringify(result, null, 2)}</code>
								</pre>
							</>
						)}
					</For>
				</details>
			)}
		</TerminalDemo>
	);
}
