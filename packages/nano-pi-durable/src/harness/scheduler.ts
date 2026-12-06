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

/** 把任务数组构造成以 `TaskId` 为键的只读 Map，便于规则函数按 ID O(1) 查询。 */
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

	// 1. 先按 ownership.taskId 建立“父任务 ID → 直接子任务列表”的邻接表，避免递归时重复全表扫描。
	const childrenByOwner = new Map<TaskId, TaskRecord[]>();
	for (const task of tasks.values()) {
		if (task.ownership.kind === "task") {
			const list = childrenByOwner.get(task.ownership.taskId) ?? [];
			list.push(task);
			childrenByOwner.set(task.ownership.taskId, list);
		}
	}

	// 2. 从根节点递归构建深拷贝任务树，隔离外部监听回调对内部记录的误修改。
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
		// 订阅 Session 提交事件，形成“提交落盘 → 通知终态等待者 / 触发 pump()”的事件自驱动闭环（无需轮询定时器）。
		this.unsubscribeSession = this.session.subscribe((pub) => {
			if (this.closed) return;
			let hasTaskChange = false;
			for (const change of pub.changes) {
				if (change.kind !== "task") continue;
				hasTaskChange = true;
				// 任一任务落盘为终态时，立刻唤醒所有正在 waitForTask(taskId) 的调用方。
				if (isTerminalTaskStatus(change.task.status)) {
					this.notifyTerminalWaiters(change.task);
				}
			}
			// 只要本笔提交动过任务表，就扫描是否有新就绪的 runnable 任务需要并发拉起。
			if (hasTaskChange) {
				void this.pump();
			}
		});
	}

	/** 注册一种任务定义，重复注册同名 kind 时抛出错误。 */
	register<TInput, TState, TOutput>(def: TaskDefinition<TInput, TState, TOutput>): this {
		// 禁止同名覆盖，防止不同阶段表静默替换已注册的任务状态机。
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
		// 便捷自动注册：若调用方直接 spawn 尚未注册的任务定义，先补齐注册再落盘。
		if (!this.definitions.has(def.kind)) {
			this.register(def);
		}
		// 通过 Session 原子写入新任务记录（初始状态为 runnable），随后主动触发一次 pump()。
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
		// 1. 在单次原子提交中修复崩溃残留：running → runnable，并唤醒已满足条件的 waiting 任务。
		await this.session.commit((tx) => {
			const all = tx.tasks();
			for (const task of all) {
				if (task.status === "running") {
					tx.updateTask(task.id, { status: "runnable" });
				}
			}
			this.wakeSatisfiedWaitersInTx(tx);
		}, ctx);
		// 2. 立即扫描并拉起全部就绪任务。
		await this.pump();
	}

	/** 主动取消指定任务，并在同一提交中级联取消所有归属后代任务。 */
	async cancel(taskId: TaskId, ctx: ChordContext = BACKGROUND_CONTEXT): Promise<TaskId[]> {
		// 1. 先在单次原子提交中将目标任务与所有归属后代统一置为 cancelled，并顺手唤醒等待它们的父任务。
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

		// 2. 落盘成功后再向内存中仍在执行外部 I/O 的阶段发送 AbortSignal，确保取消状态先持久化。
		for (const id of cancelledIds) {
			this.activeControllers.get(id)?.abort(new Error(`任务 "${id}" 已被取消。`));
		}
		return cancelledIds;
	}

	/** 等待指定任务进入任意终态（`completed` / `failed` / `cancelled`）并返回最终记录。 */
	async waitForTask(taskId: TaskId, ctx: ChordContext = BACKGROUND_CONTEXT): Promise<TaskRecord> {
		ctx.abortSignal?.throwIfAborted();
		// 1. 先通过只读事务查一次当前状态：若已进入终态直接返回，避免错过历史提交通知。
		const current = await this.session.commit((tx) => tx.task(taskId), ctx);
		if (!current) {
			throw new Error(`任务 "${taskId}" 不存在。`);
		}
		if (isTerminalTaskStatus(current.status)) {
			return current;
		}

		// 2. 尚未终结时，注册内存 waiter 等待 session.subscribe 推送终态，同时响应调用方的 abortSignal。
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
			// 无论正常终结还是被 abort，都必须注销监听器，避免 Map 与 AbortSignal 泄漏。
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
		// 通过只读事务拼装整棵任务树并推送给监听者；会话关闭期间的尾部异常直接忽略。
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

		// 立即推送首帧快照，并订阅后续所有包含任务变更的提交。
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
		// 1. 标记关闭并取消 Session 订阅，阻止后续提交继续触发 pump()。
		this.closed = true;
		this.unsubscribeSession();
		// 2. 向所有运行中的阶段发出中止信号，并等待它们退出内存执行栈（不改写存储里的 running 状态）。
		for (const controller of this.activeControllers.values()) {
			controller.abort(new Error("Scheduler 已关闭。"));
		}
		await Promise.allSettled([...this.inflightRuns]);
	}

	/** 扫描并认领当前所有已注册且处于 `"runnable"` 的任务。 */
	private async pump(): Promise<void> {
		if (this.closed) return;
		// 1. 只读事务扫描可调度任务：必须同时满足“状态为 runnable”、“已注册定义”且“当前未在本进程执行”。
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

		// 2. 为每个候选任务并发派发单阶段执行，并追踪到 inflightRuns 以便 close() 优雅等待。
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

		// 1. 第一笔短事务（原子认领）：再次确认任务仍为 runnable 才切换为 running，
		//    防止并发多次 pump() 对同一个任务重复拉起。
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

		// 2. 查找当前 phase 对应的处理函数；若定义或阶段缺失，直接将任务收敛为 failed 终态。
		const def = this.definitions.get(claimed.kind);
		const phaseFn = def?.phases[claimed.phase];
		if (!def || !phaseFn) {
			await this.commitTerminalFailure(
				taskId,
				`任务 "${claimed.kind}" 缺少阶段 "${claimed.phase}" 的处理函数。`,
			);
			return;
		}

		// 3. 登记本阶段专属 AbortController 并装配受控 TaskRuntime：
		//    阶段代码不能直接触碰底层 Storage，只能通过 runtime.commit() 写副作用、通过 runtime.outcomes() 读子任务终态。
		const controller = new AbortController();
		this.activeControllers.set(taskId, controller);

		const runtime: TaskRuntime = {
			taskId,
			signal: controller.signal,
			commit: (fn) => this.session.commit(fn),
			outcomes: async (taskIds) => {
				// 在单次只读事务中一次性读取所有目标子任务的终态结果，保证快照一致性。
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

		// 4. 在事务外执行异步阶段逻辑（LLM 调用、工具执行等耗时 I/O 不阻塞 Session 提交队列）；
		//    若进程在此期间崩溃，存储中保留 running 状态，重启后 resume() 会将其重置回 runnable 重试。
		try {
			const transition = await phaseFn(claimed, runtime);
			// 若调度器在阶段执行期间已关闭，保留存储中的 running 现场，不再继续落盘迁移。
			if (this.closed) return;

			// 5. 第二笔短事务（原子落地迁移 + 规则联动）：
			//    更新本任务状态、级联取消归属子任务、唤醒其他已满足条件的等待者，三者在同一次提交内生效。
			const cascadedIds = await this.session.commit((tx) => {
				const latest = tx.task(taskId);
				// 防并发覆盖：若本任务在执行期间已被外部 cancel() 置为终态，放弃本次迁移结果。
				if (!latest || isTerminalTaskStatus(latest.status)) {
					return [] as TaskId[];
				}

				const cancelled: TaskId[] = [];
				if (transition.kind === "next") {
					// 推进到下一阶段并保持 runnable，等待下一轮 pump() 认领。
					tx.updateTask(taskId, {
						status: "runnable",
						phase: transition.phase,
						...(transition.state !== undefined ? { state: transition.state } : {}),
						wait: null,
					});
				} else if (transition.kind === "wait") {
					// 竞态防护：子任务可能在本阶段返回 wait 前就已经全部终结，
					// 若 isWaitSatisfied() 已为 true，直接保持 runnable 进入下一阶段，避免永久挂起。
					const alreadyReady = isWaitSatisfied(transition.wait, toTaskMap(tx.tasks()));
					tx.updateTask(taskId, {
						status: alreadyReady ? "runnable" : "waiting",
						phase: transition.phase,
						...(transition.state !== undefined ? { state: transition.state } : {}),
						wait: alreadyReady ? null : transition.wait,
					});
				} else if (transition.kind === "complete") {
					// 正常完成：写入输出并级联取消仍未终结的归属子任务（例如 anySettled 竞速中的慢分支）。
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
					// 显式失败（transition.kind === "fail"）：写入错误信息并级联取消归属子任务。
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

				// 顺手扫描所有 waiting 任务，唤醒因本次状态变化而满足等待条件的父任务。
				this.wakeSatisfiedWaitersInTx(tx);
				return cancelled;
			});

			// 6. 落盘成功后再中止被级联取消子任务的内存 AbortSignal，打断其正在进行的外部 I/O。
			for (const id of cascadedIds) {
				this.activeControllers.get(id)?.abort(new Error(`父任务 "${taskId}" 已终结，子任务取消。`));
			}
		} catch (error) {
			// 若是调度器关闭或外部 cancel() 触发的中断，直接退出，不要误把任务覆写成 failed。
			if (this.closed || controller.signal.aborted) {
				return;
			}
			// 业务阶段未捕获异常：统一收敛为 failed 终态并级联取消归属子任务。
			const message = error instanceof Error ? error.message : String(error);
			await this.commitTerminalFailure(taskId, message);
		} finally {
			// 7. 释放本任务的执行占坑标记；若调度器未关闭，再次触发 pump() 推进后续就绪任务。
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
			// 1. 单次原子提交：若任务尚未终结，置为 failed、级联取消后代并唤醒等待它的父任务。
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
			// 2. 落盘后通知内存中的被取消子任务立即中止外部 I/O。
			for (const id of cascadedIds) {
				this.activeControllers.get(id)?.abort(new Error(`父任务 "${taskId}" 失败，子任务取消。`));
			}
		} catch {
			// 忽略关闭期间的提交异常。
		}
	}

	/** 在当前事务中扫描所有 `waiting` 任务，将满足等待条件的任务原子唤醒为 `runnable`。 */
	private wakeSatisfiedWaitersInTx(tx: Transaction): void {
		// 先构建当前事务视图下的任务 Map，再逐一用 isWaitSatisfied() 评估每个 waiting 任务。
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
		// 复制快照再遍历，因为每个 resolve 回调内部都会执行 cleanup() 从 Set 中删除自身。
		for (const resolve of [...waiters]) {
			resolve(task);
		}
	}
}
