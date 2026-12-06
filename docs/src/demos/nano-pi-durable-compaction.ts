/** 15.7 网页演示的实时观测状态。 */
export type NanoCompactionWebState = {
	readonly title: string;
	readonly payload: unknown;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 分步演示 `nano-pi-durable` 的三阶段 CompactionTask（select -> summarize -> place）
 * 与工具配对保护、过时判定（stale）。
 */
export async function runNanoCompactionWebDemo(
	writeLine: (line: string) => void,
	onState?: (state: NanoCompactionWebState) => void,
): Promise<void> {
	writeLine("=== CompactionTask 三阶段副作用三明治 ===");
	writeLine("[select] 事务内估算上下文 Token，从尾部向前保留 keepRecentTokens");
	writeLine(
		"[select] 检测到切点落在 ToolResultEntry 上 -> 自动前移越过前置 AssistantEntry（保护工具配对）",
	);
	onState?.({
		title: "阶段 1（select 事务）：选定安全切点并持久化检查点",
		payload: {
			phase: "select -> summarize",
			entriesToSummarize: ["e1", "e2", "e3"],
			firstKeptEntryId: "e4",
			tailEntryId: "e6",
		},
	});
	await sleep(340);

	writeLine("[summarize] 事务外执行 beforeCompact 钩子 -> 未接管时调用摘要模型生成结构化摘要");
	onState?.({
		title: "阶段 2（summarize 事务外）：不占提交线，前台对话继续推进",
		payload: {
			phase: "summarize -> place",
			summaryPreview: "## 上下文摘要 #1\n已归纳前序架构讨论与核心结论。",
		},
	});
	await sleep(320);

	writeLine(
		"[place] 事务内重读最新条目，调用 isCompactionPlacementStale() 校验是否发生 reset 或更新压缩",
	);
	writeLine("[place] 校验通过 -> 原子写入 pi.compaction（firstKeptEntryId: 'e4'）");
	onState?.({
		title: "阶段 3（place 事务）：原子落盘 pi.compaction，历史条目无损保留",
		payload: {
			status: "placed",
			entryType: "pi.compaction",
			firstKeptEntryId: "e4",
			summarizedCount: 3,
		},
	});
}

/**
 * 分步演示并发压缩冲突下的过时保护（stale）与上下文溢出自动重试（overflow）。
 */
export async function runNanoCompactionRecoveryWebDemo(
	writeLine: (line: string) => void,
	onState?: (state: NanoCompactionWebState) => void,
): Promise<void> {
	writeLine("=== 过时保护（stale）与溢出自动重试（overflow）===");
	writeLine("[stale] 压缩 A 摘要期间，对话被 reset 或更靠后的压缩 B 先落盘");
	writeLine(
		"[stale] 压缩 A 在 place 阶段判定 isCompactionPlacementStale() === true -> 放弃落盘，返回 status: 'stale'",
	);
	onState?.({
		title: "并发冲突消解：旧切点摘要自动丢弃，避免污染新上下文",
		payload: {
			taskA: { status: "stale", reason: "background", summarizedCount: 0 },
		},
	});
	await sleep(340);

	writeLine(
		"[overflow] 模型请求报错 prompt is too long -> TurnTask 自动拉起 CompactionTask(reason='overflow')",
	);
	await sleep(260);
	writeLine(
		"[overflow] 摘要落盘后，TurnTask 置 overflowRetried=true 并自动重试一次 -> 回答成功结算为 done",
	);
	onState?.({
		title: "溢出兜底完成：自动压缩并重试一次",
		payload: {
			answerStatus: "done",
			headReason: "overflow",
			overflowRetried: true,
		},
	});
}
