import { fauxExample } from "hello-pi-ai/faux-demo";
import { runStreamDemo } from "hello-pi-ai/stream-demo";
import { createSignal, Show } from "solid-js";
import TerminalDemo from "./TerminalDemo.tsx";

/** 向终端追加文本增量，等回复结束后再显示完整内容。 */
export default function PiStreamDemo() {
	const [reply, setReply] = createSignal<Awaited<ReturnType<typeof runStreamDemo>>>();

	return (
		<TerminalDemo
			label="pi-ai 流式回复演示"
			run={async (writeLine, write) => {
				setReply(undefined);
				writeLine(`[User] ${fauxExample.prompt}`);
				write("[Assistant] ");
				const message = await runStreamDemo(write);
				writeLine("");
				setReply(message);
			}}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看完整回复</summary>
					<Show when={reply()} fallback={<p>{isRunning() ? "示例运行中…" : "请先运行示例。"}</p>}>
						{(message) => (
							<>
								<p>
									<code>reply.content</code>
								</p>
								<pre>
									<code>{JSON.stringify(message().content, null, 2)}</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
