import { runSqliteTelemetryDemo } from "./sqlite-store.ts";

try {
	const result = await runSqliteTelemetryDemo();
	console.log("=== nano-chord/telemetry-sqlite 落盘与只读查询对照 ===");
	console.log("游标翻页返回不同 Trace:", result.pagedDistinct);
	console.log("错误 Trace 数量:", result.errorTraceCount);
	console.log(
		"input tokens 10s 聚合:",
		JSON.stringify(result.inputTokensMetric),
	);
	console.log("\n--- 错误 Trace 渲染 ---");
	console.log(result.errorTraceRendered);
} catch (error) {
	console.log(
		"尚未完成实现：",
		error instanceof Error ? error.message : String(error),
	);
	console.log(
		"请先补全 packages/nano-chord/src/telemetry-sqlite.ts 与 telemetry-sqlite-node.ts 中的 TODO。",
	);
}
