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
	writeLine("=== 提交线（共 3 次提交，分叉点 commit #1）===");
	await sleep(120);
	writeLine("");
	writeLine("commit #1:");
	writeLine("  [conv]  trip-root (root)");
	writeLine('  [entry] pi.user      (trip-root)  "帮我规划上海三日游第一站。"');
	writeLine('  [entry] pi.assistant (trip-root)  "第一站建议去外滩，清晨人少且江景视野开阔。"');
	writeLine("  [doc]   trip.plan @ trip-root");
	writeLine('          ops:   [["p",["stops"],0,0,["外滩"]]]');
	writeLine('          value: {"city":"上海","days":3,"stops":["外滩"]}');
	await sleep(160);
	writeLine("");
	writeLine("commit #2:");
	writeLine('  [entry] pi.user      (trip-root)  "下午顺路去哪里？"');
	writeLine('  [entry] pi.assistant (trip-root)  "下午可以顺路去豫园逛九曲桥和老城厢。"');
	writeLine("  [doc]   trip.plan @ trip-root");
	writeLine('          ops:   [["p",["stops"],1,0,["豫园"]]]');
	writeLine('          value: {"city":"上海","days":3,"stops":["外滩","豫园"]}');
	await sleep(160);
	writeLine("");
	writeLine("commit #3:");
	writeLine("  [fork]  trip-quiet-branch  <-  trip-root @ commit #1");
	writeLine('  [entry] pi.user      (trip-quiet-branch)  "我想避开人潮，改去安静些的街区。"');
	writeLine(
		'  [entry] pi.assistant (trip-quiet-branch)  "那下午改去武康路与复兴公园，步调更安静。"',
	);
	writeLine("  [doc]   trip.plan @ trip-quiet-branch");
	writeLine('          ops:   [["p",["stops"],1,0,["武康路"]]]');
	writeLine('          value: {"city":"上海","days":3,"stops":["外滩","武康路"]}');
	await sleep(160);
	writeLine("");
	writeLine("=== 根对话 (trip-root) ===");
	writeLine("  条目数: 4");
	writeLine("  当前行程: 外滩 -> 豫园");
	writeLine("  commit #1 历史快照: 外滩");
	await sleep(120);
	writeLine("");
	writeLine("=== 分叉对话 (trip-quiet-branch) ===");
	writeLine("  条目数: 4");
	writeLine("  当前行程: 外滩 -> 武康路");
	writeLine("  commit #1 跨分叉回溯: 外滩");

	onSnapshot({
		title: "Session 提交线与分叉快照（commit #3）",
		commits: [
			{ commit: 1, summary: '创建 trip-root，追加第 1 轮，TripPlanDoc += "外滩"' },
			{ commit: 2, summary: 'trip-root 追加第 2 轮，TripPlanDoc += "豫园"' },
			{ commit: 3, summary: '从 trip-root@#1 分叉 trip-quiet-branch，TripPlanDoc += "武康路"' },
		],
		rootStops: ["外滩", "豫园"],
		rootStopsAtFork: ["外滩"],
		branchStops: ["外滩", "武康路"],
		branchStopsAtFork: ["外滩"],
	});
}
