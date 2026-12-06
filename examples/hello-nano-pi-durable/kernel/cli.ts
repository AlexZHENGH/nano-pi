import { runKernelDemo } from "./kernel.ts";

const result = await runKernelDemo();

console.log(
	`=== 提交线（共 ${result.finalCommit} 次提交，分叉点 commit #${result.forkCommit}）===`,
);
for (const pub of result.publications) {
	const summary = pub.changes.map((change) => {
		if (change.kind === "conversation") {
			return change.conversation.parentId
				? `fork(${change.conversation.id} <- ${change.conversation.parentId}@#${change.conversation.forkCommit})`
				: `conversation(${change.conversation.id})`;
		}
		if (change.kind === "entry") {
			const text = String(
				(change.entry.data as { content?: string }).content ?? "",
			);
			const preview = text.length > 16 ? `${text.slice(0, 16)}…` : text;
			return `entry(${change.entry.type}:"${preview}")`;
		}
		if (change.kind === "doc") {
			return `doc(${change.docName}@${change.scopeKey} ops=${JSON.stringify(change.ops)})`;
		}
		return `task(${change.task.kind}:${change.task.status}@${change.task.phase})`;
	});
	console.log(`  commit #${pub.commit}: ${summary.join(", ")}`);
}

console.log(`\n=== 根对话 (${result.rootId}) ===`);
console.log(`条目数: ${result.rootEntryTexts.length}`);
console.log(`当前行程: ${result.rootPlanLatest.stops.join(" -> ")}`);
console.log(
	`commit #${result.forkCommit} 历史快照: ${result.rootPlanAtFork.stops.join(" -> ")}`,
);

console.log(`\n=== 分叉对话 (${result.branchId}) ===`);
console.log(`条目数: ${result.branchEntryTexts.length}`);
console.log(`当前行程: ${result.branchPlanLatest.stops.join(" -> ")}`);
console.log(
	`commit #${result.forkCommit} 跨分叉回溯: ${result.branchPlanAtFork.stops.join(" -> ")}`,
);
