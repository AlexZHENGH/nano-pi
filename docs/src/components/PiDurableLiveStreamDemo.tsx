import { createSignal, Show } from "solid-js";
import {
	type LiveStreamWebState,
	runDurableLiveStreamWebDemo,
	runDurableTranscriptResumeWebDemo,
} from "../demos/pi-durable-live-stream.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 14.2 的实时流式输出、延迟落盘状态同步以及断线缺口补齐。 */
export default function PiDurableLiveStreamDemo() {
	const [state, setState] = createSignal<LiveStreamWebState>();

	return (
		<TerminalDemo
			label="实时流式输出与延迟落盘演示"
			height="15rem"
			actions={[
				{
					label: "实时流式与延迟落盘",
					run: async (writeLine, write) => {
						setState(undefined);
						await runDurableLiveStreamWebDemo(writeLine, write, setState);
					},
				},
				{
					label: "断线重连与缺口补齐",
					run: async (writeLine) => {
						setState(undefined);
						await runDurableTranscriptResumeWebDemo(writeLine, setState);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details" open>
					<summary>实时观测：内存 pi.live 与 Storage 落盘状态</summary>
					<Show
						when={state()}
						fallback={<p>{isRunning() ? "运行中…" : "点击上方按钮开始实时观测。"}</p>}
					>
						{(current) => (
							<Show
								when={current().mode === "stream"}
								fallback={
									<>
										<p>客户端 ConversationTranscript 当前 items：</p>
										<pre>
											<code>{JSON.stringify(current().transcriptItems, null, 2)}</code>
										</pre>
									</>
								}
							>
								<p>
									UI 内存帧数：<code>{current().uiFrames}</code> ｜ Storage 流式中间帧落盘：
									<code>{current().storedPartialCommits}</code> ｜ 当前{" "}
									<code>pi.live.generation.message</code>：
									<code>
										{current().livePartialText
											? `${current().livePartialText.length} 字（deferred 暂留内存）`
											: "已清空并原子落盘为 pi.assistant"}
									</code>
								</p>
								<pre>
									<code>{JSON.stringify(current().storedCommits, null, 2)}</code>
								</pre>
							</Show>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
