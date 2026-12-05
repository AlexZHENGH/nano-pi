import {
	runConversationForkExercise,
	runHarnessBasicsDemo,
} from "./harness.ts";

// 解析可选的 --live 参数：默认离线 Faux，传入 --live 时连接 .env 中配置的真实模型
const live = process.argv.includes("--live");

const result = await runHarnessBasicsDemo({ live });

console.log(`=== 示范：用 Harness 提交两轮对话（模式：${result.mode}）===`);
result.turns.forEach((turn, index) => {
	console.log(`[User #${index + 1}] ${turn.prompt}`);
	console.log(`[Assistant #${index + 1}] ${turn.answer}`);
});
console.log("---");
console.log(`watch 增量帧数：${result.watchFrameCount}`);
console.log(`持久化条目数：${result.entryCount}`);
console.log(`内置对话文档：${result.docKinds.join(", ")}`);

console.log("\n=== 练习：从首轮回答处 Fork 分叉 ===");
const fork = await runConversationForkExercise({ live });
console.log(`[共享首轮] ${fork.sharedFirstAnswer}`);
console.log(`[根分支 #2] ${fork.rootSecondAnswer}`);
console.log(`[分叉分支 #2] ${fork.branchSecondAnswer}`);
console.log(
	`条目数：root=${fork.rootEntryCount} / branch=${fork.branchEntryCount} | 独立对话 ID：${fork.distinctIds}`,
);
