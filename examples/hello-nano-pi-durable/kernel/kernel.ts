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
	initial: () => ({ city: "上海", days: 3, stops: [] }),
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

	// 1. 创建根对话并写入首轮问答，同时在 TripPlanDoc 中原地追加第一站“外滩”。
	const { root, firstAnswer } = await session.commit((tx) => {
		const conv = tx.createConversation({ id: "trip-root" });
		tx.appendEntry(UserEntry, conv.id, {
			content: "帮我规划上海三日游第一站。",
		});
		const answer = tx.appendEntry(AssistantEntry, conv.id, {
			content: "第一站建议去外滩，清晨人少且江景视野开阔。",
		});
		const plan = tx.doc(TripPlanDoc, conv.id);
		plan.stops.push("外滩");
		return { root: conv, firstAnswer: answer };
	}, ctx);

	const forkCommit = session.commitNumber;

	// 2. 在根对话继续追加第二站“豫园”。
	await session.commit((tx) => {
		tx.appendEntry(UserEntry, root.id, { content: "下午顺路去哪里？" });
		tx.appendEntry(AssistantEntry, root.id, {
			content: "下午可以顺路去豫园逛九曲桥和老城厢。",
		});
		const plan = tx.doc(TripPlanDoc, root.id);
		plan.stops.push("豫园");
	}, ctx);

	// 3. 回到首轮回复（加入“豫园”之前）按条目 ID 分叉出一条避开人流的分支，改去“武康路”。
	const branch = await session.commit((tx) => {
		const forked = tx.forkConversation(root.id, {
			id: "trip-quiet-branch",
			atEntryId: firstAnswer.id,
		});
		tx.appendEntry(UserEntry, forked.id, {
			content: "我想避开人潮，改去安静些的街区。",
		});
		tx.appendEntry(AssistantEntry, forked.id, {
			content: "那下午改去武康路与复兴公园，步调更安静。",
		});
		const plan = tx.doc(TripPlanDoc, forked.id);
		plan.stops.push("武康路");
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
