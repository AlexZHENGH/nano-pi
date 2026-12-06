import { createSignal, Show } from "solid-js";
import {
	runSqliteTelemetryWebDemo,
	type SqliteTelemetryWebSnapshot,
} from "../demos/nano-pi-durable-sqlite-telemetry.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 15.6 的 SQLite 崩溃恢复、只读检视与 nano-pi-telemetry 树状追踪。 */
export default function NanoPiDurableSqliteTelemetryDemo() {
	const [snapshot, setSnapshot] = createSignal<SqliteTelemetryWebSnapshot>();

	return (
		<TerminalDemo
			label="SQLite 崩溃恢复与遥测追踪演示"
			height="19rem"
			actions={[
				{
					label: "运行崩溃恢复与遥测追踪",
					run: async (writeLine) => {
						setSnapshot(undefined);
						await runSqliteTelemetryWebDemo(writeLine, setSnapshot);
					},
				},
			]}
		>
			{(isRunning) => (
				<details class="terminal-details">
					<summary>查看恢复状态、Diff 与遥测时间线</summary>
					<Show
						when={snapshot()}
						fallback={<p>{isRunning() ? "正在执行 SQLite 恢复与追踪…" : "请先运行上方演示。"}</p>}
					>
						{(current) => (
							<>
								<p>{current().title}</p>
								<pre>
									<code>{current().diff}</code>
								</pre>
								<pre>
									<code>{current().trace}</code>
								</pre>
							</>
						)}
					</Show>
				</details>
			)}
		</TerminalDemo>
	);
}
