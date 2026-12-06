import { BACKGROUND_CONTEXT } from "nano-chord/context";
import { defineDoc, MemoryStorage, Session, UserEntry } from "nano-pi-durable";
import { expect, it } from "vitest";
import { runKernelDemo, TripPlanDoc } from "./kernel.ts";

it.skip("串行提交保证提交号单调递增，且异常事务完整回滚", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const storage = new MemoryStorage();
	const session = await Session.open(storage, ctx);

	const root = await session.commit(
		(tx) => tx.createConversation({ id: "c-root" }),
		ctx,
	);
	expect(session.commitNumber).toBe(1);

	// 纯读事务不推进提交号。
	const readBack = await session.commit((tx) => tx.conversation(root.id), ctx);
	expect(readBack?.id).toBe("c-root");
	expect(session.commitNumber).toBe(1);

	// 事务中途抛错时，已经写入草稿区的条目和文档变更应全部回滚。
	await expect(
		session.commit((tx) => {
			tx.appendEntry(root.id, UserEntry, { content: "不应落盘" });
			tx.setDoc(
				TripPlanDoc,
				{ city: "大阪", days: 2, stops: ["道顿堀"] },
				root.id,
			);
			throw new Error("模拟业务校验失败");
		}, ctx),
	).rejects.toThrow("模拟业务校验失败");

	expect(session.commitNumber).toBe(1);
	const afterRollback = await session.commit(
		(tx) => ({
			entries: tx.entries(root.id),
			plan: tx.doc(TripPlanDoc, root.id),
		}),
		ctx,
	);
	expect(afterRollback.entries).toHaveLength(0);
	expect(afterRollback.plan).toEqual({ city: "京都", days: 3, stops: [] });

	await session.close(ctx);
});

it.skip("多级 fork 严格按 forkCommit 截取祖先条目并保持分支隔离", async () => {
	const result = await runKernelDemo();

	expect(result.forkCommit).toBe(1);
	expect(result.finalCommit).toBe(3);

	// 根对话包含全部两轮共 4 条记录；分叉对话只继承 commit #1 的 2 条，再加上自己的 2 条。
	expect(result.rootEntryTexts).toHaveLength(4);
	expect(result.rootEntryTexts[3]).toContain("伏见稻荷大社");
	expect(result.branchEntryTexts).toHaveLength(4);
	expect(result.branchEntryTexts.join(" ")).toContain("清水寺");
	expect(result.branchEntryTexts.join(" ")).not.toContain("伏见稻荷大社");
	expect(result.branchEntryTexts[3]).toContain("岚山竹林");
});

it.skip("rewindable 文档支持 docAsOf 历史回溯、fork: asOf 继承与空分叉隔离", async () => {
	const result = await runKernelDemo();

	// 根对话最新含两站，commit #1 回溯只含第一站；分叉对话继承第一站并叠加自己的第二站。
	expect(result.rootPlanLatest.stops).toEqual(["清水寺", "伏见稻荷大社"]);
	expect(result.rootPlanAtFork.stops).toEqual(["清水寺"]);
	expect(result.branchPlanLatest.stops).toEqual(["清水寺", "岚山竹林"]);
	expect(result.branchPlanAtFork.stops).toEqual(["清水寺"]);

	// 验证文档变更日志携带 nano-chord/delta 生成的紧凑差分 ops。
	const docChanges = result.publications.flatMap((pub) =>
		pub.changes.filter((change) => change.kind === "doc"),
	);
	expect(docChanges).toHaveLength(3);
	expect(docChanges[1]?.ops).toEqual([
		["p", ["stops"], 1, 0, ["伏见稻荷大社"]],
	]);

	// 额外验证 fork: "empty" 策略：分叉后不继承父对话文档，而是回到 initial()。
	const NotesDoc = defineDoc<string[]>("trip.notes", {
		scope: "conversation",
		history: "latest",
		fork: "empty",
		initial: () => [],
	});
	const ctx = BACKGROUND_CONTEXT;
	const session = await Session.open(new MemoryStorage(), ctx);
	const { parentNotes, childNotes } = await session.commit((tx) => {
		const parent = tx.createConversation({ id: "p" });
		tx.setDoc(NotesDoc, ["带雨伞"], parent.id);
		const child = tx.forkConversation(parent.id, { id: "c", atCommit: 1 });
		return {
			parentNotes: tx.doc(NotesDoc, parent.id),
			childNotes: tx.doc(NotesDoc, child.id),
		};
	}, ctx);
	expect(parentNotes).toEqual(["带雨伞"]);
	expect(childNotes).toEqual([]);
	await session.close(ctx);
});
