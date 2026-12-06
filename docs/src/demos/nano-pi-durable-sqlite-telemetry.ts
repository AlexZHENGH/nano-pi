/** 15.6 网页演示的快照：展示 SQLite 恢复检查结果、文件 diff 与遥测追踪时间线。 */
export type SqliteTelemetryWebSnapshot = {
	readonly title: string;
	readonly dbPath: string;
	readonly inspectCommit: number;
	readonly pendingTasks: number;
	readonly readOnlyProtected: boolean;
	readonly requestIdReused: boolean;
	readonly diff: string;
	readonly trace: string;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 模拟运行 15.6 SQLite 崩溃恢复、只读检视与 content-free 遥测追踪演示。 */
export async function runSqliteTelemetryWebDemo(
	writeLine: (line: string) => void,
	onSnapshot: (snapshot: SqliteTelemetryWebSnapshot) => void,
): Promise<void> {
	writeLine("=== 15.6 SQLite 崩溃恢复与遥测全链路追踪演示 ===");
	await sleep(140);
	writeLine("  [阶段 1] 启动 Coding Agent 回合，在 GenerationTask 运行中途关闭进程…");
	await sleep(180);
	writeLine(
		"  [阶段 2] 以 readOnly: true 打开 SQLite 检视现场：commit #5，未终结任务 2 个，只读写入保护=true",
	);
	await sleep(180);
	writeLine("  [阶段 3] 重开 SQLite 并接入 InMemoryTelemetryContext，自动 resume() 续跑完成！");
	await sleep(160);
	writeLine("");
	writeLine("SQLite 文件已保留在：examples/hello-nano-pi-durable/output/session.sqlite");
	writeLine("跨重启 requestId 幂等复用：true");
	writeLine("恢复后最终回复：已将 src/version.ts 中的 APP_VERSION 从 0.1.0 升级为 0.2.0。");

	const diff = [
		"--- a/src/version.ts",
		"+++ b/src/version.ts",
		'- export const APP_VERSION = "0.1.0";',
		'+ export const APP_VERSION = "0.2.0";',
	].join("\n");

	const trace = [
		"durable.generation [ok] (18ms) provider=scripted model_id=scripted-coder stop_reason=toolUse",
		"durable.tool       [ok] (2ms)  tool_name=read is_error=false",
		"durable.generation [ok] (16ms) provider=scripted model_id=scripted-coder stop_reason=toolUse",
		"durable.tool       [ok] (2ms)  tool_name=edit is_error=false",
		"durable.generation [ok] (14ms) provider=scripted model_id=scripted-coder stop_reason=stop",
	].join("\n");

	writeLine("");
	writeLine("=== 工作区文件 Diff (src/version.ts) ===");
	for (const line of diff.split("\n")) writeLine(line);
	writeLine("");
	writeLine("=== 遥测追踪时间线（content-free）===");
	for (const line of trace.split("\n")) writeLine(line);

	onSnapshot({
		title: "SQLite 崩溃恢复与遥测全链路追踪结果",
		dbPath: "examples/hello-nano-pi-durable/output/session.sqlite",
		inspectCommit: 5,
		pendingTasks: 2,
		readOnlyProtected: true,
		requestIdReused: true,
		diff,
		trace,
	});
}
