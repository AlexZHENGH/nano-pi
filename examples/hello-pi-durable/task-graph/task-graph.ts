import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
	AssistantEntry,
	createRegistry,
	defineExtension,
	defineTask,
	Harness,
	MemoryStorage,
	type Task,
	type TaskId,
} from "@earendil-works/pi-durable";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { renderTrace } from "@earendil-works/pi-telemetry/render";
import { createDurableModels, extractAssistantText } from "../shared/models.ts";

/** 单项出行核查子任务的输入。 */
export type CheckItemInput = {
	readonly item: string;
};

/** 单项出行核查子任务的终态结果。 */
export type CheckItemResult = {
	readonly item: string;
	readonly status: "ready";
	readonly note: string;
};

/** 预设的单项核查结果说明。 */
const ITEM_NOTES: Record<string, string> = {
	天气: "周末晴转多云，海风轻柔，适合出行。",
	高铁: "早班直达列车尚有余票。",
	民宿: "临海民宿已确认可自助入住。",
};

/**
 * 子任务：执行单项出行核查并提交 `completed` 终态结果。
 */
export const CheckItemTask = defineTask<
	CheckItemInput,
	{ phase: "check" },
	CheckItemResult
>({
	name: "app.check-item",
	version: 1,
	initial: () => ({ phase: "check" }),
	phases: {
		check: async (task, runtime, ctx) => {
			const item = task.input.item;
			const note = ITEM_NOTES[item] ?? `${item} 已核查完毕。`;
			await runtime.commit(
				() => ({
					status: "terminal",
					outcome: {
						status: "completed",
						result: { item, status: "ready", note },
					},
				}),
				ctx,
			);
		},
	},
	abort: async (_task, runtime, ctx) => {
		await runtime.commit(
			() => ({
				status: "terminal",
				outcome: { status: "aborted", reason: "check_aborted" },
			}),
			ctx,
		);
	},
});

/** 父任务：周末出行总核查工作流的输入。 */
export type TripChecklistInput = {
	readonly items: readonly string[];
};

/** 父任务的阶段检查点：`dispatch` 派生子任务并挂起，`summarize` 唤醒后汇总。 */
export type TripChecklistCheckpoint =
	| { readonly phase: "dispatch" }
	| {
			readonly phase: "summarize";
			readonly childIds: readonly TaskId<CheckItemResult>[];
	  };

/** 父任务的终态汇总结果。 */
export type TripChecklistResult = {
	readonly total: number;
	readonly readyCount: number;
	readonly notes: readonly string[];
};

/**
 * 练习：用 `defineTask()` 定义名为 `"app.trip-checklist"`（`version: 1`）的父任务：
 * - `dispatch` 阶段：在 `runtime.commit()` 中为 `task.input.items` 逐项创建
 *   `ownership: { kind: "task", taskId: task.id }` 的 `CheckItemTask` 子任务，
 *   并返回 `{ status: "waiting", checkpoint: { phase: "summarize", childIds }, on: childIds, policy: "allSettled" }`；
 * - `summarize` 阶段：调用 `runtime.outcomes(task.state.checkpoint.childIds, ctx)` 读取所有子任务结果，
 *   汇总 `total`、`readyCount`、`notes` 后提交 `terminal / completed` 终态；
 * - `abort` 处理：提交 `terminal / aborted`。
 */
export function createTripChecklistTask(): Task<
	TripChecklistInput,
	TripChecklistCheckpoint,
	TripChecklistResult,
	object
> {
	return defineTask<
		TripChecklistInput,
		TripChecklistCheckpoint,
		TripChecklistResult
	>({
		name: "app.trip-checklist",
		version: 1,
		initial: () => ({ phase: "dispatch" }),
		phases: {
			dispatch: async (task, runtime, ctx) => {
				await runtime.commit(async (tx) => {
					const childIds: TaskId<CheckItemResult>[] = [];
					for (const item of task.input.items) {
						childIds.push(
							await tx.createTask(
								CheckItemTask,
								{ item },
								{ ownership: { kind: "task", taskId: task.id } },
							),
						);
					}
					return {
						status: "waiting",
						checkpoint: { phase: "summarize", childIds },
						on: childIds,
						policy: "allSettled",
					};
				}, ctx);
			},
			summarize: async (task, runtime, ctx) => {
				const outcomes = await runtime.outcomes(
					task.state.checkpoint.childIds,
					ctx,
				);
				const notes: string[] = [];
				let readyCount = 0;
				for (const outcome of outcomes) {
					if (outcome.status === "completed") {
						readyCount += 1;
						notes.push(`${outcome.result.item}：${outcome.result.note}`);
					}
				}
				await runtime.commit(
					() => ({
						status: "terminal",
						outcome: {
							status: "completed",
							result: {
								total: task.input.items.length,
								readyCount,
								notes,
							},
						},
					}),
					ctx,
				);
			},
		},
		abort: async (_task, runtime, ctx) => {
			await runtime.commit(
				() => ({
					status: "terminal",
					outcome: { status: "aborted", reason: "checklist_aborted" },
				}),
				ctx,
			);
		},
	});
}

/** 基准辅助：单独运行一个 `CheckItemTask` 并验证 `InMemoryTelemetryContext` 收到 `pi.durable.phase` Span。 */
export async function runSingleCheckTask(item: string): Promise<{
	readonly result: CheckItemResult;
	readonly spanNames: readonly string[];
}> {
	const ctx = BACKGROUND_CONTEXT;
	const telemetry = new InMemoryTelemetryContext();
	const registry = createRegistry();
	registry.install(
		defineExtension({ name: "checklist-base", tasks: [CheckItemTask] }),
	);

	const { models } = createDurableModels();
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models, registry, telemetry },
		ctx,
	);
	try {
		const root = await harness.root(ctx);
		const taskId = await root.commit(
			(tx) =>
				tx.createTask(
					CheckItemTask,
					{ item },
					{ ownership: { kind: "conversation" } },
				),
			ctx,
		);
		const settled = await harness.waitForTask(taskId, ctx);
		if (settled.state.outcome.status !== "completed") {
			throw new Error(`子任务未完成：${settled.state.outcome.status}`);
		}
		return {
			result: settled.state.outcome.result,
			spanNames: telemetry.getSpans().map((span) => span.name),
		};
	} finally {
		await harness.close(ctx);
	}
}

/** 14.5 主流程中的对话提示词（用于同时演示对话提交的 content-free 遥测）。 */
export const TASK_GRAPH_GREETING_PROMPT = "用一句话祝我周末海边旅行愉快。";

/** `runTaskGraphTelemetry` 的运行参数。 */
export type TaskGraphTelemetryOptions = {
	readonly live?: boolean;
};

/** `runTaskGraphTelemetry` 的结构化结果。 */
export type TaskGraphTelemetryResult = {
	readonly mode: "faux" | "live";
	readonly checklistResult: TripChecklistResult;
	/** `watchTaskGraph()` 期间是否观测到父任务进入 `waiting` 态且等待 3 个子任务。 */
	readonly sawParentWaiting: boolean;
	/** 任务图观测到的最大并发活跃任务节点数。 */
	readonly maxLiveNodes: number;
	readonly greetingAnswer: string;
	readonly spanNames: readonly string[];
	readonly metricNames: readonly string[];
	readonly renderedTraces: readonly string[];
};

/**
 * 统一主流程：运行父子任务图（`TripChecklistTask` -> 3 个 `CheckItemTask`）与一轮对话提交，
 * 全程通过 `harness.watchTaskGraph()` 观测任务图演进，并通过 `InMemoryTelemetryContext` + `renderTrace()` 输出遥测树。
 */
export async function runTaskGraphTelemetry(
	options: TaskGraphTelemetryOptions = {},
): Promise<TaskGraphTelemetryResult> {
	const ctx = BACKGROUND_CONTEXT;
	const telemetry = new InMemoryTelemetryContext();
	const checklistTask = createTripChecklistTask();

	const registry = createRegistry();
	registry.install(
		defineExtension({
			name: "trip-checklist",
			tasks: [CheckItemTask, checklistTask],
		}),
	);

	const { models, modelRef, mode } = createDurableModels({
		live: options.live,
		responses: [fauxAssistantMessage("祝你周末海边之行微风和煦、满载好心情！")],
	});

	const harness = await Harness.open(
		new MemoryStorage(),
		{ models, registry, telemetry },
		ctx,
	);

	try {
		const root = await harness.root(ctx, { agent: { model: modelRef } });

		// 1. 挂载 watchTaskGraph()，观测父任务的 waiting 状态与子任务的 owner 边
		let sawParentWaiting = false;
		let maxLiveNodes = 0;
		const inspectGraph = (
			tasks: Readonly<
				Record<string, import("@earendil-works/pi-durable").TaskGraphNode>
			>,
		) => {
			const nodes = Object.values(tasks);
			if (nodes.length > maxLiveNodes) {
				maxLiveNodes = nodes.length;
			}
			for (const node of nodes) {
				if (
					node.kind === "app.trip-checklist" &&
					node.state.status === "waiting" &&
					node.state.on.length === 3
				) {
					sawParentWaiting = true;
				}
			}
		};

		const graphWatch = await harness.watchTaskGraph(ctx);
		inspectGraph(graphWatch.value.tasks);
		graphWatch.start(async (call) => {
			if (call.kind === "value") {
				inspectGraph(call.value.tasks);
			}
		});

		// 2. 创建父任务并等待其派生 3 个并行子任务、挂起等待、再唤醒汇总
		const parentId = await root.commit(
			(tx) =>
				tx.createTask(
					checklistTask,
					{ items: ["天气", "高铁", "民宿"] },
					{ ownership: { kind: "conversation" } },
				),
			ctx,
		);
		const parentSettled = await harness.waitForTask(parentId, ctx);
		if (parentSettled.state.outcome.status !== "completed") {
			throw new Error(`父任务未完成：${parentSettled.state.outcome.status}`);
		}

		// 3. 再跑一轮普通对话提交，一并观测 pi.durable.submit 与 pi.generation 的 content-free 遥测
		const sub = await root.submit(
			{ type: "input", content: TASK_GRAPH_GREETING_PROMPT },
			ctx,
		);
		const settledSub = await sub.wait(ctx);
		if (settledSub.status !== "done" || settledSub.type !== "input") {
			throw new Error(`对话提交未完成：${settledSub.status}`);
		}
		const greetingEntry = await root.commit(
			(tx) => tx.entry(AssistantEntry, settledSub.answer),
			ctx,
		);

		await harness.waitForIdle(ctx);
		await graphWatch.stop();

		// 4. 读取遥测 Trace 与指标，使用 renderTrace() 渲染时间线树
		const { traces } = await telemetry.findTraces();
		const renderedTraces = traces.map((trace) => renderTrace(trace.spans));
		const spanNames = Array.from(
			new Set(telemetry.getSpans().map((s) => s.name)),
		);
		const metricNames = Array.from(
			new Set(telemetry.getMetrics().map((m) => m.name)),
		);

		return {
			mode,
			checklistResult: parentSettled.state.outcome.result,
			sawParentWaiting,
			maxLiveNodes,
			greetingAnswer: extractAssistantText(greetingEntry),
			spanNames,
			metricNames,
			renderedTraces,
		};
	} finally {
		await harness.close(ctx);
	}
}
