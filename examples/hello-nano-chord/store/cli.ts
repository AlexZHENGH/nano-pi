import { runStoreDemo } from "./store.ts";

try {
	const result = await runStoreDemo();
	console.log("=== nano-chord SQLite 存储与结构化表对照 ===");
	console.log("重启恢复 tags:", JSON.stringify(result.restoredTags));
	console.log("重启恢复 note:", result.restoredNote);
	console.log("e1 累加 hits:", result.e1Hits);
	console.log("未完成第 1 页:", JSON.stringify(result.firstPageIds));
	console.log("未完成第 2 页:", JSON.stringify(result.secondPageIds));
	console.log("已完成计数:", result.finishedCount);
} catch (error) {
	console.log(
		"尚未完成实现：",
		error instanceof Error ? error.message : String(error),
	);
	console.log("请先补全 packages/nano-chord/src/store.ts 中的 TODO。");
}
