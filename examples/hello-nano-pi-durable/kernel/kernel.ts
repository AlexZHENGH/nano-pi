import { BACKGROUND_CONTEXT } from "nano-chord/context";
import {
	AssistantEntry,
	type Commit,
	type CommitPublication,
	defineDoc,
	MemoryStorage,
	Session,
	UserEntry,
} from "nano-pi-durable";

/** 对话作用域的旅行行程文档：保留完整版本历史，分叉时按 forkCommit 继承父对话快照。 */
export type TripPlan = {
	city: string;
	days: number;
	stops: string[];
};

export const TripPlanDoc = defineDoc<TripPlan>("trip.plan", {
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ city: "京都", days: 3, stops: [] }),
});

/** 持久化内核场景演示的完整输出摘要。 */
export type KernelDemoResult = {
	readonly rootId: string;
	readonly branchId: string;
	readonly forkCommit: Commit;
	readonly finalCommit: Commit;
	readonly rootEntryTexts: readonly string[];
	readonly branchEntryTexts: readonly string[];
	readonly rootPlanLatest: TripPlan;
	readonly rootPlanAtFork: TripPlan;
	readonly branchPlanLatest: TripPlan;
	readonly branchPlanAtFork: TripPlan;
	readonly publications: readonly CommitPublication[];
};

/**
 * 演示 Session 单调提交线、对话 fork 血缘继承与 rewindable 文档回溯。
 */
export async function runKernelDemo(): Promise<KernelDemoResult> {
	const ctx = BACKGROUND_CONTEXT;
	const storage = new MemoryStorage();
	const session = await Session.open(storage, ctx);
	const publications: CommitPublication[] = [];
	session.subscribe((pub) => publications.push(pub));

	// 1. 创建根对话并写入首轮问答，同时在 TripPlanDoc 中加入第一站“清水寺”。
	const root = await session.commit((tx) => {
		const conv = tx.createConversation({ id: "trip-root" });
		tx.appendEntry(conv.id, UserEntry, {
			content: "帮我规划京都三日赏枫第一站。",
		});
		tx.appendEntry(conv.id, AssistantEntry, {
			content: "第一站建议去清水寺，清晨人少且红叶视野开阔。",
		});
		tx.updateDoc(
			TripPlanDoc,
			(plan) => ({ ...plan, stops: [...plan.stops, "清水寺"] }),
			conv.id,
		);
		return conv;
	}, ctx);

	const forkCommit = session.commitNumber;

	// 2. 在根对话继续追加第二站“伏见稻荷大社”。
	await session.commit((tx) => {
		tx.appendEntry(root.id, UserEntry, { content: "下午顺路去哪里？" });
		tx.appendEntry(root.id, AssistantEntry, {
			content: "下午可以顺路去伏见稻荷大社走千本鸟居。",
		});
		tx.updateDoc(
			TripPlanDoc,
			(plan) => ({ ...plan, stops: [...plan.stops, "伏见稻荷大社"] }),
			root.id,
		);
	}, ctx);

	// 3. 回到 forkCommit（加入“伏见稻荷大社”之前）分叉出一条避开人流的分支，改去“岚山竹林”。
	const branch = await session.commit((tx) => {
		const forked = tx.forkConversation(root.id, {
			id: "trip-quiet-branch",
			atCommit: forkCommit,
		});
		tx.appendEntry(forked.id, UserEntry, {
			content: "我想避开人潮，改去西郊。",
		});
		tx.appendEntry(forked.id, AssistantEntry, {
			content: "那下午改去岚山竹林与天龙寺，步调更安静。",
		});
		tx.updateDoc(
			TripPlanDoc,
			(plan) => ({ ...plan, stops: [...plan.stops, "岚山竹林"] }),
			forked.id,
		);
		return forked;
	}, ctx);

	// 4. 读取两个分支的逻辑条目历史、当前文档以及在 forkCommit 时的历史快照。
	const snapshot = await session.commit((tx) => {
		const rootEntries = tx.entries(root.id);
		const branchEntries = tx.entries(branch.id);
		return {
			rootEntryTexts: rootEntries.map((entry) =>
				String((entry.data as { content?: string }).content ?? ""),
			),
			branchEntryTexts: branchEntries.map((entry) =>
				String((entry.data as { content?: string }).content ?? ""),
			),
			rootPlanLatest: tx.doc(TripPlanDoc, root.id),
			rootPlanAtFork: tx.docAsOf(TripPlanDoc, forkCommit, root.id),
			branchPlanLatest: tx.doc(TripPlanDoc, branch.id),
			branchPlanAtFork: tx.docAsOf(TripPlanDoc, forkCommit, branch.id),
		};
	}, ctx);

	const finalCommit = session.commitNumber;
	await session.close(ctx);

	return {
		rootId: root.id,
		branchId: branch.id,
		forkCommit,
		finalCommit,
		...snapshot,
		publications,
	};
}
