/** 网页演示实时刷新的任务图与遥测状态。 */
export type TaskGraphWebState = {
	readonly title: string;
	readonly payload: unknown;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 分步演示 14.5 的父子任务图（dispatch -> waiting -> summarize）演进。
 */
export async function runDurableTaskGraphWebDemo(
	writeLine: (line: string) => void,
	onState?: (state: TaskGraphWebState) => void,
): Promise<void> {
	writeLine("=== 持久化父子任务图（watchTaskGraph）===");
	writeLine("[dispatch] app.trip-checklist#2 创建 3 个子任务并提交 waiting 检查点");
	onState?.({
		title: "TaskGraph 快照：父任务挂起（waiting），3 个子任务并行执行",
		payload: {
			"2": {
				kind: "app.trip-checklist",
				state: { status: "waiting", phase: "summarize", on: [3, 4, 5], policy: "allSettled" },
			},
			"3": { kind: "app.check-item", owner: 2, state: { status: "running", phase: "check" } },
			"4": { kind: "app.check-item", owner: 2, state: { status: "running", phase: "check" } },
			"5": { kind: "app.check-item", owner: 2, state: { status: "running", phase: "check" } },
		},
	});
	await sleep(340);

	writeLine("[children] 天气 / 高铁 / 民宿 3 个子任务相继提交 completed 终态");
	await sleep(280);

	writeLine("[summarize] 所有子任务终结 -> Harness 自动唤醒父任务进入 summarize 阶段");
	writeLine("  - 天气：周末晴转多云，海风轻柔，适合出行。");
	writeLine("  - 高铁：早班直达列车尚有余票。");
	writeLine("  - 民宿：临海民宿已确认可自助入住。");
	onState?.({
		title: "父任务汇总完成，所有活跃节点清空",
		payload: { total: 3, readyCount: 3, liveNodes: 0 },
	});
}

/**
 * 分步演示 14.5 的内置 content-free 遥测与 renderTrace 输出。
 */
export async function runDurableTelemetryWebDemo(
	writeLine: (line: string) => void,
	onState?: (state: TaskGraphWebState) => void,
): Promise<void> {
	writeLine("=== 内置遥测（InMemoryTelemetryContext + renderTrace）===");
	await sleep(160);

	const traceLines = [
		'pi.durable.phase task.id=2 task.name="app.trip-checklist" phase="dispatch" outcome="waiting" (0.62ms)',
		'  pi.durable.phase task.id=3 task.name="app.check-item" phase="check" outcome="completed" (0.21ms)',
		'  pi.durable.phase task.id=4 task.name="app.check-item" phase="check" outcome="completed" (0.19ms)',
		'  pi.durable.phase task.id=5 task.name="app.check-item" phase="check" outcome="completed" (0.18ms)',
		'pi.durable.phase task.id=2 task.name="app.trip-checklist" phase="summarize" outcome="completed" (0.31ms)',
		'pi.durable.submit submission.type="input" conversation.id=1 result="placed" (0.45ms)',
		'  · pi.durable.entry entry.id=6 entry.kind="pi.user" (+0.22ms)',
	];
	for (const line of traceLines) {
		writeLine(line);
		await sleep(110);
	}

	onState?.({
		title: "采集到的 Span 与 Metric 摘要（严格 content-free，不含任何对话正文）",
		payload: {
			spanNames: ["pi.durable.phase", "pi.durable.submit"],
			metricNames: ["pi.durable.phase.duration", "pi.durable.tasks.active"],
		},
	});
}
