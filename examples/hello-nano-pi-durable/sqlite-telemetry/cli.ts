import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runSqliteTelemetryDemo } from "./sqlite-telemetry.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

console.log("=== 15.6 SQLite 崩溃恢复与遥测全链路追踪演示 ===");
const result = await runSqliteTelemetryDemo();

console.log(`\nSQLite 文件已保留在：${relative(repoRoot, result.dbPath)}`);
console.log(
	`只读检视现场：commit #${result.inspectCommitBeforeResume}，未终结任务 ${result.inspectPendingTasks} 个，只读写入保护=${result.readOnlyRejectedWrite}`,
);
console.log(`跨重启 requestId 幂等复用：${result.requestIdReusedAfterRestart}`);
console.log(`恢复后最终回复：${result.resumedAnswer}`);

console.log("\n=== 工作区文件 Diff (src/version.ts) ===");
console.log(result.versionDiff);

console.log("\n=== 遥测追踪时间线（nano-pi-telemetry renderTrace）===");
console.log(result.traceText);
