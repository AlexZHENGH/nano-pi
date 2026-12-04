import { runSqliteTelemetryDemo } from "./sqlite-store.ts";

const result = await runSqliteTelemetryDemo();
console.log(
	"=== @earendil-works/chord/telemetry-sqlite 落盘与离线查询示范 ===",
);
console.log("游标翻页返回不同 Trace:", result.pagedDistinct);
console.log("错误 Trace 数量:", result.errorTraceCount);
console.log("input tokens 10s 聚合:", JSON.stringify(result.inputTokensMetric));
console.log("\n--- 错误 Trace 渲染 ---");
console.log(result.errorTraceRendered);
