import { runBookmarkExercise, runDocumentsDemo } from "./documents.ts";

/** 运行 10.2 本地终端示例，依次打印 TodoBoard 示范与 BookmarkStore 练习进度。 */
async function main() {
	const demo = await runDocumentsDemo();

	console.log("=== 示范流程（TodoBoard + Delta）===");
	console.log(`titles: ${JSON.stringify(demo.titles)}`);
	console.log(`count: ${demo.count}`);
	console.log(`firstNote: ${demo.firstNote}`);
	console.log(`rolledBack: ${demo.rolledBack}`);
	console.log(`mapShared 计算记录: ${JSON.stringify(demo.computedTitles)}`);
	console.log(`watch 收到帧数: ${demo.watchOps.length}`);
	console.log(`首帧 ops: ${JSON.stringify(demo.watchOps[0] ?? [])}`);
	console.log(`慢监听器折叠后帧数: ${demo.slowFrameCount}`);
	console.log(`deltaReplica: ${JSON.stringify(demo.deltaReplica)}`);

	const exercise = await runBookmarkExercise();
	console.log("\n=== 练习流程（BookmarkStore）===");
	console.log(
		`tags: ${exercise.tags.length > 0 ? JSON.stringify(exercise.tags) : "(未完成 TODO)"}`,
	);
	console.log(`count: ${exercise.count}`);
	console.log(`firstUrl: ${exercise.firstUrl || "(未完成 TODO)"}`);
	console.log(`rolledBack: ${exercise.rolledBack}`);
	console.log(`opsBatches 数量: ${exercise.opsBatches.length}`);
	console.log(`replayed.items 数量: ${exercise.replayed.items.length}`);
}

await main();
