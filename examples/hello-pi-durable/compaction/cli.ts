import { runCompactionDemo } from "./compaction.ts";

const live = process.argv.includes("--live");
const result = await runCompactionDemo({ live });

console.log(
	`=== 14.6 后台上下文压缩与手动 compact() 演示（模式：${result.mode}）===`,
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

console.log("\n=== 压缩机制验收 ===");
console.log(`  后台阈值自动压缩触发: ${result.backgroundCompacted}`);
console.log(
	`  忙碌期手动 compact() 回答前状态: ${result.manualStatusBeforeAnswer}`,
);
console.log(
	`  忙碌期手动 compact() 回答后状态: ${result.manualStatusAfterAnswer}`,
);
console.log(
	`  最终视角: ${result.finalContextMessages} 条上下文消息（底层仍保留全部 ${result.finalStoredEntries} 条条目）`,
);
