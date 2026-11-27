import { runFauxDemo, writeFauxConversation } from "hello-pi-ai/faux-demo";
import { createSignal, Show } from "solid-js";
import TerminalDemo from "./TerminalDemo.tsx";

/** 同时展示终端对话和同一次调用的请求与回复。 */
export default function PiFauxDemo() {
	const [observation, setObservation] = createSignal<Awaited<ReturnType<typeof runFauxDemo>>>();

	return (
		<>
			<TerminalDemo
				label="Faux 模型调用演示"
				run={async (writeLine) => {
					setObservation(undefined);
					const result = await runFauxDemo();
					writeFauxConversation(result.reply, writeLine);
					setObservation(result);
				}}
			/>
			<Show when={observation()}>
				{(result) => (
					<details class="callout callout-note">
						<summary class="callout-title">查看请求和回复的数据</summary>
						<p>
							<code>context.messages</code>
						</p>
						<pre>
							<code>{JSON.stringify(result().receivedMessages, null, 2)}</code>
						</pre>
						<p>
							<code>reply.content</code>
						</p>
						<pre>
							<code>{JSON.stringify(result().reply.content, null, 2)}</code>
						</pre>
					</details>
				)}
			</Show>
		</>
	);
}
