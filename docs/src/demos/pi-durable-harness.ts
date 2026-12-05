/** 网页演示中的单条转录本快照结构。 */
export type HarnessWebEntry = {
	readonly id: number;
	readonly conversationId: number;
	readonly kind: "pi.user" | "pi.assistant";
	readonly text: string;
};

/** 网页演示结束后可展开查看的持久化快照。 */
export type HarnessWebSnapshot = {
	readonly title: string;
	readonly docs: readonly string[];
	readonly entries: readonly HarnessWebEntry[];
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 分步演示 14.1 的 Harness 提交、watch 增量观测与持久化条目落盘。
 */
export async function runDurableHarnessBasicsWebDemo(
	writeLine: (line: string) => void,
	onSnapshot?: (snapshot: HarnessWebSnapshot) => void,
): Promise<void> {
	const entries: HarnessWebEntry[] = [];
	const docs = ["pi.agent", "pi.inbox", "pi.live", "pi.provider", "pi.usage"];
	const publish = () =>
		onSnapshot?.({
			title: "根对话已落盘转录本（entries）与内置文档（docs）",
			docs,
			entries: [...entries],
		});

	writeLine("=== 用 Harness 提交两轮对话 ===");
	await sleep(160);

	writeLine("[User #1] 用一句话介绍上海秋天最值得逛的地方。");
	entries.push({
		id: 1,
		conversationId: 1,
		kind: "pi.user",
		text: "用一句话介绍上海秋天最值得逛的地方。",
	});
	publish();
	await sleep(240);

	writeLine("[Assistant #1] 上海秋天最值得逛的是外滩万国建筑群与武康路梧桐大道。");
	entries.push({
		id: 2,
		conversationId: 1,
		kind: "pi.assistant",
		text: "上海秋天最值得逛的是外滩万国建筑群与武康路梧桐大道。",
	});
	publish();
	await sleep(220);

	writeLine("[User #2] 顺着刚才的话题，再用一句话推荐一种当地小吃。");
	entries.push({
		id: 3,
		conversationId: 1,
		kind: "pi.user",
		text: "顺着刚才的话题，再用一句话推荐一种当地小吃。",
	});
	publish();
	await sleep(240);

	writeLine("[Assistant #2] 漫步途中可以尝一尝刚出锅的生煎包或热腾腾的小笼包。");
	entries.push({
		id: 4,
		conversationId: 1,
		kind: "pi.assistant",
		text: "漫步途中可以尝一尝刚出锅的生煎包或热腾腾的小笼包。",
	});
	publish();
	await sleep(140);

	writeLine("---");
	writeLine("watch 增量帧数：6 | 持久化条目数：4");
	writeLine(`内置对话文档：${docs.join(", ")}`);
}

/**
 * 分步演示 14.1 练习的 root.fork() 对话分叉与双分支隔离效果。
 */
export async function runDurableConversationForkWebDemo(
	writeLine: (line: string) => void,
	onSnapshot?: (snapshot: HarnessWebSnapshot) => void,
): Promise<void> {
	const entries: HarnessWebEntry[] = [];
	const docs = ["pi.agent", "pi.inbox", "pi.live", "pi.provider", "pi.usage"];
	const publish = () =>
		onSnapshot?.({
			title: "双分支转录本对照（conversationId: 1 为根对话，2 为分叉分支）",
			docs,
			entries: [...entries],
		});

	writeLine("=== 从首轮回答处分叉对话 ===");
	await sleep(160);

	writeLine("[root #1] 出发前最重要的是查好潮汐与天气，并带上防晒和防风外套。");
	entries.push(
		{
			id: 1,
			conversationId: 1,
			kind: "pi.user",
			text: "周末去海边短途旅行，用一句话说出发前最重要的一项准备。",
		},
		{
			id: 2,
			conversationId: 1,
			kind: "pi.assistant",
			text: "出发前最重要的是查好潮汐与天气，并带上防晒和防风外套。",
		},
	);
	publish();
	await sleep(260);

	writeLine("[fork] 调用 root.fork(entryId=2) -> 创建独立分支 branch (conversationId=2)");
	await sleep(220);

	writeLine("[root #2] 雨天可以改去海边美术馆看展，顺便在临海咖啡馆听雨休息。");
	entries.push(
		{
			id: 3,
			conversationId: 1,
			kind: "pi.user",
			text: "如果当天预报有雨，用一句话给一个室内备选安排。",
		},
		{
			id: 4,
			conversationId: 1,
			kind: "pi.assistant",
			text: "雨天可以改去海边美术馆看展，顺便在临海咖啡馆听雨休息。",
		},
	);
	publish();
	await sleep(240);

	writeLine("[branch #2] 晴朗无风时最值得傍晚沿着海岸线骑行，顺便看一场海上日落。");
	entries.push(
		{
			id: 5,
			conversationId: 2,
			kind: "pi.user",
			text: "如果当天晴朗无风，用一句话给一个最值得安排的户外活动。",
		},
		{
			id: 6,
			conversationId: 2,
			kind: "pi.assistant",
			text: "晴朗无风时最值得傍晚沿着海岸线骑行，顺便看一场海上日落。",
		},
	);
	publish();
	await sleep(140);

	writeLine("---");
	writeLine("root 条目数：4（共享 1,2 + 独立 3,4）");
	writeLine("branch 条目数：4（共享 1,2 + 独立 5,6）");
}
