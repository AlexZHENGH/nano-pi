/** 网页演示实时刷新的 SQLite 恢复与忙碌控制状态。 */
export type RecoveryWebState = {
	readonly title: string;
	readonly snapshot: Record<string, unknown>;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 分步演示 14.4 的 SQLite 中途关闭、readOnly 旁路检查与重启 resume 续跑。
 */
export async function runDurableSqliteRecoveryWebDemo(
	writeLine: (line: string) => void,
	onState?: (state: RecoveryWebState) => void,
): Promise<void> {
	writeLine("=== SQLite 持久化与重启恢复 ===");
	writeLine('[Run #1] 打开 output/session.sqlite -> 提交 requestId="weekend-trip-1"');
	onState?.({
		title: "Run #1：已提交 pi.user，模型请求进行中突然关闭 Harness",
		snapshot: {
			sqliteFile: "output/session.sqlite",
			submission: { id: 1, requestId: "weekend-trip-1", status: "placed" },
			task: { kind: "pi.generation", status: "running" },
		},
	});
	await sleep(320);

	writeLine("[Close] 进程退出 / Harness.close() -> 未完成请求保留在 SQLite 磁盘中");
	await sleep(280);

	writeLine("[ReadOnly] 以 readOnly: true 重开 -> inspect() 查出 1 个挂起任务、1 条未结算提交");
	onState?.({
		title: "ReadOnly 旁路检查：不触发任何调度，仅读取磁盘状态",
		snapshot: {
			readOnly: true,
			pendingTasks: ["pi.generation (pending)"],
			unsettledSubmissions: ["submission#1 (placed)"],
		},
	});
	await sleep(340);

	writeLine('[Run #2] 重开同一 SQLite -> 重复提交 requestId="weekend-trip-1" 命中幂等去重');
	await sleep(260);

	writeLine("[Resume] 调用 harness.resume() -> 自动续跑 pi.generation 直到 done");
	writeLine("[Assistant] 青岛很适合周末两日游：第一天逛八大关和栈桥，第二天去小麦岛吹海风看日落。");
	onState?.({
		title: "Run #2：重启续跑完成，幂等无重复条目",
		snapshot: {
			deduplicatedSameId: true,
			submissionStatus: "done",
			totalEntries: 2,
		},
	});
}

/**
 * 分步演示 14.4 练习的忙碌控制（reject / steer / abort）与非破坏性 reset。
 */
export async function runDurableBusyControlWebDemo(
	writeLine: (line: string) => void,
	onState?: (state: RecoveryWebState) => void,
): Promise<void> {
	writeLine("=== 忙碌对话控制与非破坏性 reset ===");
	writeLine("[Busy] 首轮请求进行中，对话处于忙碌状态（pi.live.run 存在）");
	onState?.({
		title: "忙碌期间的 pi.inbox 队列与控制动作",
		snapshot: { inbox: [], status: "busy" },
	});
	await sleep(280);

	writeLine("[whenBusy: reject] 提交被拒绝 -> 抛出 ConversationBusy");
	await sleep(240);

	writeLine("[whenBusy: steer] 引导消息入队（优先考虑高铁，不要自驾）");
	writeLine('[abort] 撤回另一条排队提交 -> 返回 "aborted"');
	onState?.({
		title: "撤回排队项后，仅剩 steer 留在 pi.inbox",
		snapshot: {
			rejectedBusy: true,
			withdrawStatus: "aborted",
			inbox: ["steer: 请优先考虑高铁，不要推荐自驾。"],
		},
	});
	await sleep(340);

	writeLine("[Settle] 首轮结束 -> steer 自动触发下一轮回答（高铁方案）");
	await sleep(260);

	writeLine("[reset] 调用 root.reset(handoff) -> 写入 pi.reset，活跃上下文归 1，完整历史保留 5 条");
	onState?.({
		title: "reset() 后活跃上下文与完整历史对比",
		snapshot: {
			resetHeadKind: "pi.reset",
			activeEntryCount: 1,
			totalHistoryEntries: 5,
		},
	});
}
