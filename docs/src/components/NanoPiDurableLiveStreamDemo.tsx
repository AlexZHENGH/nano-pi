import { createSignal, Show } from "solid-js";
import {
	type LiveStreamWebSnapshot,
	runLiveStreamWebDemo,
} from "../demos/nano-pi-durable-live-stream.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 15.5 的双窗口延迟落盘（pi.live）与 ConversationTranscript 分页/补洞。 */
export default function NanoPiDurableLiveStreamDemo() {
	const [snapshot, setSnapshot] = createSignal<LiveStreamWebSnapshot>();

	return (
		<TerminalDemo
			label="实时流式与延迟落盘演示"
			height="18rem"
			actions={[
				{
					label: "运行流式合并与断线补洞",
					run: async (writeLine, write) => {
						setSnapshot(undefined);
						await runLiveStreamWebDemo(writeLine, write, setSnapshot);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看合并落盘统计与补洞快照</summary>
					<Show
						when={snapshot()}
						fallback={<p>{isRunning() ? "正在流式生成并统计落盘次数…" : "请先运行上方演示。"}</p>}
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
