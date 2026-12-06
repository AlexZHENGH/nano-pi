import { BACKGROUND_CONTEXT, type Context as ChordContext } from "nano-chord/context";
import type { Session } from "../session/session.ts";
import type {
	SpawnTaskOptions,
	TaskDefinition,
	TaskGraphNode,
	TaskId,
	TaskOutcome,
	TaskRecord,
	TaskRuntime,
	Transaction,
} from "../types.ts";
import {
	collectCascadeCancellations,
	isTerminalTaskStatus,
	isWaitSatisfied,
} from "./scheduler-rules.ts";

/** 把任务数组构造成以 `TaskId` 为键的只读 Map，便于规则函数查询。 */
function toTaskMap(tasks: readonly TaskRecord[]): Map<TaskId, TaskRecord> {
	const map = new Map<TaskId, TaskRecord>();
	for (const task of tasks) {
		map.set(task.id, task);
	}
	return map;
}

/** 根据任务列表组装以 `rootTaskId` 为根的任务树快照。 */
function buildTaskGraph(
	rootTaskId: TaskId,
	tasks: ReadonlyMap<TaskId, TaskRecord>,
): TaskGraphNode | undefined {
	const root = tasks.get(rootTaskId);
	if (!root) return undefined;

	const childrenByOwner = new Map<TaskId, TaskRecord[]>();
	for (const task of tasks.values()) {
		if (task.ownership.kind === "task") {
			const list = childrenByOwner.get(task.ownership.taskId) ?? [];
			list.push(task);
			childrenByOwner.set(task.ownership.taskId, list);
		}
	}

	const buildNode = (task: TaskRecord): TaskGraphNode => {
		const children = (childrenByOwner.get(task.id) ?? []).map((child) => buildNode(child));
		return { task: structuredClone(task), children };
	};

	return buildNode(root);
}

/**
 * 持久化任务状态机调度器。
 *
 * 职责：
 * - 注册 `TaskDefinition`，认领 `runnable` 任务并发执行其当前阶段；
 * - 每次提交后自动扫描 `waiting` 任务，满足等待条件时原子唤醒；
 * - 当父任务进入终态（完成/失败/取消）时，级联取消所有归属后代任务并中断其执行信号；
 * - 重开持久化存储后调用 `resume()`，将崩溃时停在 `running` 的任务重置为 `runnable` 续跑。
 */
export class Scheduler {
	private readonly session: Session;
	private readonly definitions = new Map<string, TaskDefinition>();
	private readonly activeControllers = new Map<TaskId, AbortController>();
	private readonly inflightRuns = new Set<Promise<void>>();
	private readonly terminalWaiters = new Map<TaskId, Set<(task: TaskRecord) => void>>();
	private readonly unsubscribeSession: () => void;
	private closed = false;

	constructor(session: Session) {
		this.session = session;
		this.unsubscribeSession = this.session.subscribe((pub) => {
			if (this.closed) return;
			let hasTaskChange = false;
			for (const change of pub.changes) {
				if (change.kind !== "task") continue;
				hasTaskChange = true;
				if (isTerminalTaskStatus(change.task.status)) {
					this.notifyTerminalWaiters(change.task);
				}
			}
			if (hasTaskChange) {
				void this.pump();
			}
		});
	}

	/** 注册一种任务定义，重复注册同名 kind 时抛出错误。 */
	register<TInput, TState, TOutput>(def: TaskDefinition<TInput, TState, TOutput>): this {
		if (this.definitions.has(def.kind)) {
			throw new Error(`任务类型 "${def.kind}" 已注册。`);
		}
		this.definitions.set(def.kind, def as unknown as TaskDefinition);
		return this;
	}

	/** 在单次提交中派生一条新任务并触发调度。 */
	async spawn<TInput, TState, TOutput>(
		def: TaskDefinition<TInput, TState, TOutput>,
		input: TInput,
		options?: SpawnTaskOptions,
		ctx: ChordContext = BACKGROUND_CONTEXT,
	): Promise<TaskRecord<TInput, TState, TOutput>> {
		if (!this.definitions.has(def.kind)) {
			this.register(def);
		}
		const record = await this.session.commit((tx) => tx.spawnTask(def, input, options), ctx);
		void this.pump();
		return record;
	}

	/**
	 * 恢复并拉起存储中所有未终结的任务。
	 *
	 * 若上次进程崩溃时有任务停留在 `"running"`，会先原子重置回 `"runnable"` 从当前阶段重试；
	 * 同时检查所有 `"waiting"` 任务，若等待条件已满足则立即唤醒。
	 */
	async resume(ctx: ChordContext = BACKGROUND_CONTEXT): Promise<void> {
		if (this.closed) return;
		await this.session.commit((tx) => {
			const all = tx.tasks();
			for (const task of all) {
				if (task.status === "running") {
					tx.updateTask(task.id, { status: "runnable" });
				}
			}
			this.wakeSatisfiedWaitersInTx(tx);
		}, ctx);
		await this.pump();
	}

	/** 主动取消指定任务，并在同一提交中级联取消所有归属后代任务。 */
	async cancel(taskId: TaskId, ctx: ChordContext = BACKGROUND_CONTEXT): Promise<TaskId[]> {
		const cancelledIds = await this.session.commit((tx) => {
			const target = tx.task(taskId);
			if (!target || isTerminalTaskStatus(target.status)) {
				return [] as TaskId[];
			}
			const ids: TaskId[] = [taskId];
			tx.updateTask(taskId, { status: "cancelled", wait: null });

			const cascade = collectCascadeCancellations(taskId, toTaskMap(tx.tasks()));
			for (const childId of cascade) {
				tx.updateTask(childId, { status: "cancelled", wait: null });
				ids.push(childId);
			}
			this.wakeSatisfiedWaitersInTx(tx);
			return ids;
		}, ctx);

		// 通知正在执行中的被取消任务立即中止外部 I/O。
		for (const id of cancelledIds) {
			this.activeControllers.get(id)?.abort(new Error(`任务 "${id}" 已被取消。`));
		}
		return cancelledIds;
	}

	/** 等待指定任务进入任意终态（`completed` / `failed` / `cancelled`）并返回最终记录。 */
	async waitForTask(taskId: TaskId, ctx: ChordContext = BACKGROUND_CONTEXT): Promise<TaskRecord> {
		ctx.abortSignal?.throwIfAborted();
		const current = await this.session.commit((tx) => tx.task(taskId), ctx);
		if (!current) {
			throw new Error(`任务 "${taskId}" 不存在。`);
		}
		if (isTerminalTaskStatus(current.status)) {
			return current;
		}

		return await new Promise<TaskRecord>((resolve, reject) => {
			const waiters = this.terminalWaiters.get(taskId) ?? new Set();
			const onDone = (task: TaskRecord) => {
				cleanup();
				resolve(task);
			};
			const onAbort = () => {
				cleanup();
				reject(ctx.abortSignal?.reason ?? new Error("等待任务已取消。"));
			};
			const cleanup = () => {
				waiters.delete(onDone);
				if (waiters.size === 0) {
					this.terminalWaiters.delete(taskId);
				}
				ctx.abortSignal?.removeEventListener("abort", onAbort);
			};

			waiters.add(onDone);
			this.terminalWaiters.set(taskId, waiters);
			ctx.abortSignal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	/**
	 * 监听以 `rootTaskId` 为根的任务树变化。
	 *
	 * 订阅后会立即异步推送一次当前快照，之后每当有任务提交落盘就推送最新任务树。
	 */
	watchTaskGraph(rootTaskId: TaskId, listener: (graph: TaskGraphNode) => void): () => void {
		let active = true;
		const emitCurrent = async () => {
			if (!active || this.closed) return;
			try {
				const graph = await this.session.commit((tx) =>
					buildTaskGraph(rootTaskId, toTaskMap(tx.tasks())),
				);
				if (active && graph) {
					listener(graph);
				}
			} catch {
				// 会话关闭期间忽略尾部快照读取。
			}
		};

		void emitCurrent();
		const unsub = this.session.subscribe((pub) => {
			if (!active) return;
			if (pub.changes.some((change) => change.kind === "task")) {
				void emitCurrent();
			}
		});

		return () => {
			active = false;
			unsub();
		};
	}

	/**
	 * 停止调度器并中止所有正在进行的阶段执行。
	 *
	 * 注意：不主动改写存储中处于 `"running"` 的任务，用于保留真实中断现场，
	 * 以便重新打开存储后通过 `resume()` 验证崩溃恢复语义。
	 */
	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		this.unsubscribeSession();
		for (const controller of this.activeControllers.values()) {
			controller.abort(new Error("Scheduler 已关闭。"));
		}
		await Promise.allSettled([...this.inflightRuns]);
	}

	/** 扫描并认领当前所有已注册且处于 `"runnable"` 的任务。 */
	private async pump(): Promise<void> {
		if (this.closed) return;
		let runnableIds: TaskId[];
		try {
			runnableIds = await this.session.commit((tx) => {
				const ids: TaskId[] = [];
				for (const task of tx.tasks()) {
					if (
						task.status === "runnable" &&
						this.definitions.has(task.kind) &&
						!this.activeControllers.has(task.id)
					) {
						ids.push(task.id);
					}
				}
				return ids;
			});
		} catch {
			return;
		}

		for (const taskId of runnableIds) {
			if (this.closed || this.activeControllers.has(taskId)) continue;
			const runPromise = this.executeSinglePhase(taskId).finally(() => {
				this.inflightRuns.delete(runPromise);
			});
			this.inflightRuns.add(runPromise);
		}
	}

	/** 认领并执行单个任务的一次阶段调用，随后原子写入迁移结果。 */
	private async executeSinglePhase(taskId: TaskId): Promise<void> {
		if (this.closed) return;

		// 1. 原子认领：仅当任务仍为 runnable 时才切换为 running。
		let claimed: TaskRecord | undefined;
		try {
			claimed = await this.session.commit((tx) => {
				const current = tx.task(taskId);
				if (!current || current.status !== "runnable") return undefined;
				return tx.updateTask(taskId, { status: "running" });
			});
		} catch {
			return;
		}
		if (!claimed) return;

		const def = this.definitions.get(claimed.kind);
		const phaseFn = def?.phases[claimed.phase];
		if (!def || !phaseFn) {
			await this.commitTerminalFailure(
				taskId,
				`任务 "${claimed.kind}" 缺少阶段 "${claimed.phase}" 的处理函数。`,
			);
			return;
		}

		const controller = new AbortController();
		this.activeControllers.set(taskId, controller);

		const runtime: TaskRuntime = {
			taskId,
			signal: controller.signal,
			commit: (fn) => this.session.commit(fn),
			outcomes: async (taskIds) => {
				return await this.session.commit((tx) => {
					const results: TaskOutcome[] = [];
					for (const id of taskIds) {
						const record = tx.task(id);
						if (!record || !isTerminalTaskStatus(record.status)) {
							throw new Error(`子任务 "${id}" 尚未进入终态，无法读取 outcome。`);
						}
						if (record.status === "completed") {
							results.push({
								taskId: id,
								status: "completed",
								output: record.output ?? null,
							});
						} else if (record.status === "failed") {
							results.push({
								taskId: id,
								status: "failed",
								error: record.error ?? "未知错误",
							});
						} else {
							results.push({ taskId: id, status: "cancelled" });
						}
					}
					return results;
				});
			},
		};

		// 2. 在事务外执行阶段逻辑。
		try {
			const transition = await phaseFn(claimed, runtime);
			if (this.closed) return;

			// 3. 在单次原子提交内落地迁移、级联取消归属子任务并唤醒等待者。
			const cascadedIds = await this.session.commit((tx) => {
				const latest = tx.task(taskId);
				if (!latest || isTerminalTaskStatus(latest.status)) {
					return [] as TaskId[];
				}

				const cancelled: TaskId[] = [];
				if (transition.kind === "next") {
					tx.updateTask(taskId, {
						status: "runnable",
						phase: transition.phase,
						...(transition.state !== undefined ? { state: transition.state } : {}),
						wait: null,
					});
				} else if (transition.kind === "wait") {
					const alreadyReady = isWaitSatisfied(transition.wait, toTaskMap(tx.tasks()));
					tx.updateTask(taskId, {
						status: alreadyReady ? "runnable" : "waiting",
						phase: transition.phase,
						...(transition.state !== undefined ? { state: transition.state } : {}),
						wait: alreadyReady ? null : transition.wait,
					});
				} else if (transition.kind === "complete") {
					tx.updateTask(taskId, {
						status: "completed",
						output: transition.output,
						wait: null,
					});
					const cascade = collectCascadeCancellations(taskId, toTaskMap(tx.tasks()));
					for (const childId of cascade) {
						tx.updateTask(childId, { status: "cancelled", wait: null });
						cancelled.push(childId);
					}
				} else {
					tx.updateTask(taskId, {
						status: "failed",
						error: transition.error,
						wait: null,
					});
					const cascade = collectCascadeCancellations(taskId, toTaskMap(tx.tasks()));
					for (const childId of cascade) {
						tx.updateTask(childId, { status: "cancelled", wait: null });
						cancelled.push(childId);
					}
				}

				this.wakeSatisfiedWaitersInTx(tx);
				return cancelled;
			});

			for (const id of cascadedIds) {
				this.activeControllers.get(id)?.abort(new Error(`父任务 "${taskId}" 已终结，子任务取消。`));
			}
		} catch (error) {
			// 若是因调度器关闭或任务已取消触发的中断，不把任务改写成 failed。
			if (this.closed || controller.signal.aborted) {
				return;
			}
			const message = error instanceof Error ? error.message : String(error);
			await this.commitTerminalFailure(taskId, message);
		} finally {
			this.activeControllers.delete(taskId);
			if (!this.closed) {
				void this.pump();
			}
		}
	}

	/** 把未捕获异常收敛为任务 failed 终态，并同步级联取消归属子任务与唤醒等待者。 */
	private async commitTerminalFailure(taskId: TaskId, message: string): Promise<void> {
		if (this.closed) return;
		try {
			const cascadedIds = await this.session.commit((tx) => {
				const latest = tx.task(taskId);
				if (!latest || isTerminalTaskStatus(latest.status)) {
					return [] as TaskId[];
				}
				tx.updateTask(taskId, { status: "failed", error: message, wait: null });
				const cascade = collectCascadeCancellations(taskId, toTaskMap(tx.tasks()));
				for (const childId of cascade) {
					tx.updateTask(childId, { status: "cancelled", wait: null });
				}
				this.wakeSatisfiedWaitersInTx(tx);
				return cascade;
			});
			for (const id of cascadedIds) {
				this.activeControllers.get(id)?.abort(new Error(`父任务 "${taskId}" 失败，子任务取消。`));
			}
		} catch {
			// 忽略关闭期间的提交异常。
		}
	}

	/** 在当前事务中扫描所有 `waiting` 任务，将满足等待条件的任务原子唤醒为 `runnable`。 */
	private wakeSatisfiedWaitersInTx(tx: Transaction): void {
		const map = toTaskMap(tx.tasks());
		for (const task of map.values()) {
			if (task.status === "waiting" && task.wait && isWaitSatisfied(task.wait, map)) {
				tx.updateTask(task.id, { status: "runnable", wait: null });
			}
		}
	}

	/** 通知等待该任务终结的 Promise 监听器。 */
	private notifyTerminalWaiters(task: TaskRecord): void {
		const waiters = this.terminalWaiters.get(task.id);
		if (!waiters) return;
		for (const resolve of [...waiters]) {
			resolve(task);
		}
	}
}
