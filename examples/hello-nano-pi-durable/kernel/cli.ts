import { runKernelDemo } from "./kernel.ts";

const result = await runKernelDemo();

console.log(
	`=== 提交线（共 ${result.finalCommit} 次提交，分叉点 commit #${result.forkCommit}）===`,
);
for (const pub of result.publications) {
	console.log(`\ncommit #${pub.commit}:`);
	for (const change of pub.changes) {
		if (change.kind === "conversation") {
			if (change.conversation.parentId) {
				console.log(
					`  [fork]  ${change.conversation.id}  <-  ${change.conversation.parentId} @ commit #${change.conversation.forkCommit}`,
				);
			} else {
				console.log(`  [conv]  ${change.conversation.id} (root)`);
			}
		} else if (change.kind === "entry") {
			const text = String(
				(change.entry.data as { content?: string }).content ?? "",
			);
			console.log(
				`  [entry] ${change.entry.type.padEnd(12)} (${change.entry.conversationId})  "${text}"`,
			);
		} else if (change.kind === "doc") {
			console.log(`  [doc]   ${change.docName} @ ${change.scopeKey}`);
			console.log(`          ops:   ${JSON.stringify(change.ops)}`);
			console.log(`          value: ${JSON.stringify(change.value)}`);
		} else {
			console.log(
				`  [task]  ${change.task.kind} (${change.task.status} @ ${change.task.phase})`,
			);
		}
	}
}

console.log(`\n=== 根对话 (${result.rootId}) ===`);
console.log(`  条目数: ${result.rootEntryTexts.length}`);
console.log(`  当前行程: ${result.rootPlanLatest.stops.join(" -> ")}`);
console.log(
	`  commit #${result.forkCommit} 历史快照: ${result.rootPlanAtFork.stops.join(" -> ")}`,
);

console.log(`\n=== 分叉对话 (${result.branchId}) ===`);
console.log(`  条目数: ${result.branchEntryTexts.length}`);
console.log(`  当前行程: ${result.branchPlanLatest.stops.join(" -> ")}`);
console.log(
	`  commit #${result.forkCommit} 跨分叉回溯: ${result.branchPlanAtFork.stops.join(" -> ")}`,
);
