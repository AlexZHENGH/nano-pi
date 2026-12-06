/** 网页演示实时刷新的上下文压缩观测状态。 */
export type CompactionWebState = {
	readonly title: string;
	readonly payload: unknown;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 分步演示 14.6 的后台阈值自动压缩与忙碌期手动 compact() 回合边界落盘。
 */
export async function runDurableCompactionWebDemo(
	writeLine: (line: string) => void,
	onState?: (state: CompactionWebState) => void,
): Promise<void> {
	writeLine("=== 后台阈值自动压缩与忙碌期手动 compact() ===");
	writeLine("[turn 1] 提问“住在哪里最方便？” -> 模型可见 2 条 / 底层存储 2 条");
	await sleep(220);

	writeLine("[turn 2] 提问“有什么必吃的海鲜和小吃？” -> 模型可见 4 条 / 底层存储 4 条");
	await sleep(220);

	writeLine(
		"[turn 3] 上下文跨过 backgroundTokens 阈值 -> 后台启动 CompactionTask（不阻塞当前回答）",
	);
	onState?.({
		title: "LiveDoc (pi.live) 观测：后台压缩任务正在运行",
		payload: {
			compactions: [{ taskId: 9, trigger: "threshold", attempt: 1 }],
			contextMessages: 4,
			storedEntries: 7,
		},
	});
	await sleep(340);

	writeLine("[turn 3] 后台摘要落盘为 pi.compaction -> 模型可见 4 条 / 底层存储 7 条 [threshold]");
	await sleep(260);

	writeLine("[busy] 提问“市区交通怎么安排？”进行中 -> 同时调用 root.compact('保留住宿与美食清单')");
	writeLine("[manual] 摘要先行完成，提交状态：queued（等待当前回答结束后在 turn boundary 落盘）");
	onState?.({
		title: "忙碌期手动压缩：摘要已就绪，停留在收件箱等待回合边界",
		payload: {
			activeGeneration: "running",
			manualPlacementStatus: "queued",
		},
	});
	await sleep(360);

	writeLine("[boundary] 当前回答落盘 -> 手动压缩提交自动结算为 done");
	writeLine("[result] 最终视角：模型可见 5 条消息 / 底层完整保留 15 条条目 [manual]");
	onState?.({
		title: "回合边界落盘完成：模型上下文收缩，历史条目无损保留",
		payload: {
			manualPlacementStatus: "done",
			headReason: "manual",
			contextMessages: 5,
			storedEntries: 15,
		},
	});
}

/**
 * 分步演示 14.6 的上下文溢出自动恢复（overflow）与 beforeCompact 钩子。
 */
export async function runDurableOverflowWebDemo(
	writeLine: (line: string) => void,
	onState?: (state: CompactionWebState) => void,
): Promise<void> {
	writeLine("=== 上下文溢出自动压缩重试（overflow）===");
	writeLine("[request #1] 发送请求 -> 供应商返回错误：prompt is too long");
	onState?.({
		title: "触发上下文溢出：GenerationTask 暂停并拉起 overflow 压缩任务",
		payload: {
			stopReason: "error",
			errorMessage: "prompt is too long",
			recoveryAction: "spawn CompactionTask(reason='overflow')",
		},
	});
	await sleep(340);

	writeLine("[compaction] CompactionTask 生成摘要并写入 pi.compaction（reason: 'overflow'）");
	await sleep(280);

	writeLine("[request #2] 用压缩后的上下文自动重试一次 -> 回答成功结算为 done");
	onState?.({
		title: "溢出自动恢复完成",
		payload: {
			answerStatus: "done",
			headReason: "overflow",
			contextMessages: 3,
			storedEntries: 6,
		},
	});
}
