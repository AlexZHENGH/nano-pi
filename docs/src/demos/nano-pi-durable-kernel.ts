/** 15.1 网页演示的快照数据结构，用于展示提交线、分叉血缘与文档历史回溯结果。 */
export type KernelWebSnapshot = {
	readonly title: string;
	readonly commits: readonly {
		readonly commit: number;
		readonly summary: string;
	}[];
	readonly rootStops: readonly string[];
	readonly rootStopsAtFork: readonly string[];
	readonly branchStops: readonly string[];
	readonly branchStopsAtFork: readonly string[];
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 模拟运行 15.1 持久化内核场景：展示提交线、分叉隔离与 rewindable 文档回溯。 */
export async function runKernelWebDemo(
	writeLine: (line: string) => void,
	onSnapshot: (snapshot: KernelWebSnapshot) => void,
): Promise<void> {
	writeLine("=== 提交线（京都赏枫行程）===");
	await sleep(120);
	writeLine(
		'  commit #1: conversation(trip-root), entry(pi.user:"帮我规划京都三日赏枫第一站。"), doc(trip.plan@trip-root ops=[["p",["stops"],0,0,["清水寺"]]])',
	);
	await sleep(160);
	writeLine(
		'  commit #2: entry(pi.user:"下午顺路去哪里？"), doc(trip.plan@trip-root ops=[["p",["stops"],1,0,["伏见稻荷大社"]]])',
	);
	await sleep(160);
	writeLine(
		'  commit #3: fork(trip-quiet-branch <- trip-root@#1), entry(pi.user:"我想避开人潮，改去西郊。"), doc(trip.plan@trip-quiet-branch ops=[["p",["stops"],1,0,["岚山竹林"]]])',
	);
	await sleep(160);
	writeLine("");
	writeLine("=== 根对话 (trip-root) ===");
	writeLine("条目数: 4");
	writeLine("当前行程: 清水寺 -> 伏见稻荷大社");
	writeLine("commit #1 历史快照: 清水寺");
	await sleep(120);
	writeLine("");
	writeLine("=== 分叉对话 (trip-quiet-branch) ===");
	writeLine("条目数: 4（继承 commit #1 的 2 条 + 分支新增 2 条）");
	writeLine("当前行程: 清水寺 -> 岚山竹林");
	writeLine("commit #1 跨分叉回溯: 清水寺");

	onSnapshot({
		title: "Session 提交线与分叉快照（commit #3）",
		commits: [
			{ commit: 1, summary: '创建 trip-root，追加第 1 轮，TripPlanDoc += "清水寺"' },
			{ commit: 2, summary: 'trip-root 追加第 2 轮，TripPlanDoc += "伏见稻荷大社"' },
			{ commit: 3, summary: '从 trip-root@#1 分叉 trip-quiet-branch，TripPlanDoc += "岚山竹林"' },
		],
		rootStops: ["清水寺", "伏见稻荷大社"],
		rootStopsAtFork: ["清水寺"],
		branchStops: ["清水寺", "岚山竹林"],
		branchStopsAtFork: ["清水寺"],
	});
}
