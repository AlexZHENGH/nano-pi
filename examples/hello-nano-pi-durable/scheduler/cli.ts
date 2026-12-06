import { runSchedulerDemo } from "./scheduler.ts";

console.log("=== 工程交付前巡检任务图（watchTaskGraph 实时状态）===");
const result = await runSchedulerDemo((line) => {
	console.log(`  ${line}`);
});

console.log(`\n=== 巡检汇总报告（${result.report.release}）===`);
for (const item of result.report.passed) {
	console.log(`  [PASS] ${item}`);
}
for (const item of result.report.failed) {
	console.log(`  [FAIL] ${item}`);
}

console.log("\n=== 镜像竞速（anySettled + 级联取消）===");
console.log(`  胜出镜像: ${result.raceWinner}`);
for (const [name, status] of Object.entries(result.raceChildStatuses)) {
	console.log(`  ${name}: ${status}`);
}
