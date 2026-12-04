import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAuditRestartExercise, runStoreDemo } from "./store.ts";

/** 运行 10.3 本地终端示例，依次打印 Notebook/History 示范与 AuditJournal 练习进度。 */
async function main() {
	const demo = await runStoreDemo();

	console.log("=== 示范流程（SQLite 重启恢复 + Edits 游标分页）===");
	console.log(`restoredTags: ${JSON.stringify(demo.restoredTags)}`);
	console.log(`restoredNote(standup): ${demo.restoredNote}`);
	console.log(`e1Hits: ${demo.e1Hits}`);
	console.log(`open page 1: ${JSON.stringify(demo.firstPageIds)}`);
	console.log(`open page 2: ${JSON.stringify(demo.secondPageIds)}`);
	console.log(`finishedCount: ${demo.finishedCount}`);

	const dir = await mkdtemp(join(tmpdir(), "chord-audit-cli-"));
	try {
		const exercise = await runAuditRestartExercise(join(dir, "audit.db"));
		console.log("\n=== 练习流程（AuditJournal 重启恢复）===");
		console.log(`restoredTotal: ${exercise.restoredTotal}`);
		console.log(
			`pending page 1: ${exercise.firstPageIds.length > 0 ? JSON.stringify(exercise.firstPageIds) : "(未完成 TODO)"}`,
		);
		console.log(
			`pending page 2: ${exercise.secondPageIds.length > 0 ? JSON.stringify(exercise.secondPageIds) : "(未完成 TODO)"}`,
		);
		console.log(`reviewedCount: ${exercise.reviewedCount}`);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

await main();
