import {
	runTaskGraphTelemetry,
	TASK_GRAPH_GREETING_PROMPT,
} from "./task-graph.ts";

const live = process.argv.includes("--live");
const result = await runTaskGraphTelemetry({ live });

console.log(`=== 持久化任务图与内置遥测（模式：${result.mode}）===`);
console.log(
	`父任务汇总：共 ${result.checklistResult.total} 项，就绪 ${result.checklistResult.readyCount} 项`,
);
for (const note of result.checklistResult.notes) {
	console.log(`  - ${note}`);
}
console.log(
	`TaskGraph 观测：父任务进入 waiting(3)=${result.sawParentWaiting} | 峰值活跃节点=${result.maxLiveNodes}`,
);
console.log(`\n[User] ${TASK_GRAPH_GREETING_PROMPT}`);
console.log(`[Assistant] ${result.greetingAnswer}`);

console.log("\n=== 内置遥测（DURABLE_TELEMETRY_SCHEMA）===");
console.log(`采集到的 Span 类型：${result.spanNames.join(", ")}`);
console.log(`采集到的 Metric 指标：${result.metricNames.join(", ")}`);
console.log("\n--- renderTrace() 输出 ---");
for (const tree of result.renderedTraces) {
	console.log(tree);
}
