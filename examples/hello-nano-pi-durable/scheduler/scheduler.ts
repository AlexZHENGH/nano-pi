import { BACKGROUND_CONTEXT } from "nano-chord/context";
import {
	defineTask,
	MemoryStorage,
	Scheduler,
	Session,
	type TaskGraphNode,
	type TaskId,
} from "nano-pi-durable";

/** 单个工程巡检子任务的输入。 */
export type CheckStepInput = {
	readonly name: string;
	readonly delayMs: number;
	readonly shouldFail?: boolean;
};

/** 单个工程巡检子任务的输出。 */
export type CheckStepOutput = {
	readonly name: string;
	readonly detail: string;
};

/** 工程交付前巡检父任务的输入。 */
export type ReleaseCheckInput = {
	readonly release: string;
	readonly steps: readonly CheckStepInput[];
};

/** 工程交付前巡检父任务的内部持久化状态。 */
export type ReleaseCheckState = {
	readonly childIds: readonly TaskId[];
};

/** 工程交付前巡检父任务的最终汇总输出。 */
export type ReleaseCheckReport = {
	readonly release: string;
	readonly passed: readonly string[];
	readonly failed: readonly string[];
	readonly cancelled: readonly string[];
};

/** 支持 AbortSignal 的轻量异步等待，供子检查任务模拟耗时操作。 */
function delayWithSignal(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(signal.reason ?? new Error("aborted"));
			return;
		}
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal.reason ?? new Error("aborted"));
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

/** 叶子检查任务：执行单项校验并产出通过或失败结果。 */
export const CheckStepTask = defineTask<CheckStepInput, null, CheckStepOutput>(
	"check.step",
	{
		initialPhase: "run",
		phases: {
			async run(task, runtime) {
				await delayWithSignal(task.input.delayMs, runtime.signal);
				if (task.input.shouldFail) {
					return { kind: "fail", error: `${task.input.name} 检查未通过` };
				}
				return {
					kind: "complete",
					output: {
						name: task.input.name,
						detail: `${task.input.name} 通过（耗时 ${task.input.delayMs}ms）`,
					},
				};
			},
		},
	},
);

/**
 * 工程交付前巡检父任务：
 * 1. `dispatch` 阶段派生全部归属子任务并挂起在 `waiting` + `allSettled`；
 * 2. 全部子任务终结后自动唤醒进入 `summarize` 阶段，聚合 `runtime.outcomes()` 生成报告。
 */
export const ReleaseCheckTask = defineTask<
	ReleaseCheckInput,
	ReleaseCheckState,
	ReleaseCheckReport
>("release.check", {
	initialPhase: "dispatch",
	initialState: () => ({ childIds: [] }),
	phases: {
		async dispatch(task, runtime) {
			const childIds = await runtime.commit((tx) => {
				const ids: TaskId[] = [];
				for (const step of task.input.steps) {
					const child = tx.spawnTask(CheckStepTask, step, {
						ownership: { kind: "task", taskId: runtime.taskId },
					});
					ids.push(child.id);
				}
				return ids;
			});

			return {
				kind: "wait",
				phase: "summarize",
				wait: { kind: "allSettled", taskIds: childIds },
				state: { childIds },
			};
		},

		async summarize(task, runtime) {
			const outcomes = await runtime.outcomes(task.state.childIds);
			const passed: string[] = [];
			const failed: string[] = [];
			const cancelled: string[] = [];

			for (const outcome of outcomes) {
				if (outcome.status === "completed") {
					const output = outcome.output as CheckStepOutput;
					passed.push(output.detail);
				} else if (outcome.status === "failed") {
					failed.push(outcome.error);
				} else {
					cancelled.push(outcome.taskId);
				}
			}

			return {
				kind: "complete",
				output: {
					release: task.input.release,
					passed,
					failed,
					cancelled,
				},
			};
		},
	},
});

/** 竞速父任务：演示 `anySettled` 等待条件与父任务终结后的归属子任务级联取消。 */
export const MirrorRaceTask = defineTask<
	{ readonly mirrors: readonly CheckStepInput[] },
	{ readonly childIds: readonly TaskId[] },
	{ readonly winner: string }
>("mirror.race", {
	initialPhase: "race",
	initialState: () => ({ childIds: [] }),
	phases: {
		async race(task, runtime) {
			const childIds = await runtime.commit((tx) =>
				task.input.mirrors.map(
					(mirror) =>
						tx.spawnTask(CheckStepTask, mirror, {
							ownership: { kind: "task", taskId: runtime.taskId },
						}).id,
				),
			);
			return {
				kind: "wait",
				phase: "pick",
				wait: { kind: "anySettled", taskIds: childIds },
				state: { childIds },
			};
		},
		async pick(task, runtime) {
			const settled = await runtime.commit((tx) =>
				task.state.childIds
					.map((id) => tx.task(id))
					.find((record) => record?.status === "completed"),
			);
			const output = settled?.output as CheckStepOutput | undefined;
			return {
				kind: "complete",
				output: { winner: output?.name ?? "unknown" },
			};
		},
	},
});

/** 把任务树格式化为单行缩略字符串，便于 CLI 与日志观察状态迁移。 */
export function formatTaskGraphLine(graph: TaskGraphNode): string {
	const children = graph.children
		.map((child) => {
			const name =
				(child.task.input as { name?: string }).name ?? child.task.id;
			return `${name}:${child.task.status}`;
		})
		.join(", ");
	return `${graph.task.kind}[${graph.task.status}@${graph.task.phase}] -> (${children})`;
}

/** 15.2 调度器场景演示的完整汇总结果。 */
export type SchedulerDemoResult = {
	readonly report: ReleaseCheckReport;
	readonly graphSnapshots: readonly string[];
	readonly raceWinner: string;
	readonly raceChildStatuses: Readonly<Record<string, string>>;
};

/**
 * 运行 15.2 任务状态机调度器演示：
 * 1. `ReleaseCheckTask` 并发执行 3 个子检查项并聚合 `allSettled` 报告；
 * 2. `MirrorRaceTask` 在最快镜像完成后通过 `anySettled` 胜出，并级联取消慢镜像子任务。
 */
export async function runSchedulerDemo(
	onGraphLine?: (line: string) => void,
): Promise<SchedulerDemoResult> {
	const ctx = BACKGROUND_CONTEXT;
	const storage = new MemoryStorage();
	const session = await Session.open(storage, ctx);
	const scheduler = new Scheduler(session);
	scheduler
		.register(CheckStepTask)
		.register(ReleaseCheckTask)
		.register(MirrorRaceTask);

	const graphSnapshots: string[] = [];
	const root = await scheduler.spawn(
		ReleaseCheckTask,
		{
			release: "v0.15.2",
			steps: [
				{ name: "format", delayMs: 25 },
				{ name: "typecheck", delayMs: 45 },
				{ name: "unit-test", delayMs: 65 },
			],
		},
		{ id: "release-check-root" },
		ctx,
	);

	const unwatch = scheduler.watchTaskGraph(root.id, (graph) => {
		const line = formatTaskGraphLine(graph);
		if (graphSnapshots[graphSnapshots.length - 1] !== line) {
			graphSnapshots.push(line);
			onGraphLine?.(line);
		}
	});

	const settledRoot = await scheduler.waitForTask(root.id, ctx);
	unwatch();

	// 演示 anySettled 竞速与父任务完成后对慢子任务的级联取消。
	const raceRoot = await scheduler.spawn(
		MirrorRaceTask,
		{
			mirrors: [
				{ name: "mirror-fast", delayMs: 20 },
				{ name: "mirror-slow", delayMs: 200 },
			],
		},
		{ id: "mirror-race-root" },
		ctx,
	);
	const settledRace = await scheduler.waitForTask(raceRoot.id, ctx);

	const raceChildStatuses = await session.commit((tx) => {
		const statuses: Record<string, string> = {};
		for (const task of tx.tasks()) {
			if (
				task.ownership.kind === "task" &&
				task.ownership.taskId === raceRoot.id
			) {
				const name = (task.input as CheckStepInput).name;
				statuses[name] = task.status;
			}
		}
		return statuses;
	}, ctx);

	await scheduler.close();
	await session.close(ctx);

	return {
		report: settledRoot.output as ReleaseCheckReport,
		graphSnapshots,
		raceWinner: (settledRace.output as { winner: string }).winner,
		raceChildStatuses,
	};
}
