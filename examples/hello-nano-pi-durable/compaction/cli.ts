import { runNanoCompactionDemo } from "./compaction.ts";

const live = process.argv.includes("--live");
const result = await runNanoCompactionDemo({ live });

console.log(
	`=== 15.7 nano-pi-durable 持久化上下文压缩演示（模式：${result.mode}）===`,
);
for (const turn of result.turns) {
	const reasonTag = turn.headReason ? ` [compaction: ${turn.headReason}]` : "";
	console.log(
		`- ${turn.label}: 模型可见 ${turn.contextMessages} 条消息 / 底层存储 ${turn.storedEntries} 条条目${reasonTag}`,
	);
	if (turn.summaryPreview) {
		console.log(`  摘要预览: ${turn.summaryPreview}`);
	}
}

console.log("\n=== 压缩与恢复验收 ===");
console.log(`  后台/阈值自动压缩触发: ${result.backgroundCompacted}`);
console.log(
	`  手动 compact() 结果: status=${result.manualOutput.status}, summarizedCount=${result.manualOutput.summarizedCount}`,
);
if (result.overflowAnswerStatus) {
	console.log(
		`  溢出自动恢复: answerStatus=${result.overflowAnswerStatus}, headReason=${result.overflowHeadReason ?? "none"}`,
	);
}
console.log(
	`  最终视角: ${result.finalContextMessages} 条上下文消息（底层完整保留 ${result.finalStoredEntries} 条条目）`,
);
