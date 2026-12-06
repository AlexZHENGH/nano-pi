import type { TaskId, TaskRecord, TaskStatus, TaskWait } from "../types.ts";

/** 判断任务状态是否已进入终态（终态任务不再迁移）。 */
export function isTerminalTaskStatus(status: TaskStatus): boolean {
	return status === "completed" || status === "failed" || status === "cancelled";
}

/**
 * 判断某个 `waiting` 任务的等待条件是否已经满足。
 *
 * 规则：
 * - 若 `wait.taskIds` 为空，无需等待，直接返回 `true`；
 * - `"allSettled"`：当且仅当 `wait.taskIds` 中每个任务都存在且已处于终态（`completed` / `failed` / `cancelled`）时返回 `true`；
 * - `"anySettled"`：只要 `wait.taskIds` 中任意一个任务存在且已处于终态即返回 `true`。
 */
export function isWaitSatisfied(wait: TaskWait, tasks: ReadonlyMap<TaskId, TaskRecord>): boolean {
	if (wait.taskIds.length === 0) {
		return true;
	}

	// 按 wait.kind 分别检查 allSettled 与 anySettled 条件，注意空数组直接视为已满足。
	if (wait.kind === "allSettled") {
		return wait.taskIds.every((id) => {
			const record = tasks.get(id);
			return record !== undefined && isTerminalTaskStatus(record.status);
		});
	}

	return wait.taskIds.some((id) => {
		const record = tasks.get(id);
		return record !== undefined && isTerminalTaskStatus(record.status);
	});
}

/**
 * 当 `ownerTaskId` 进入终态（完成、失败或被取消）时，递归收集所有归属于它且尚未终结的后代任务 ID。
 *
 * 规则：
 * - 任务 A 归属于任务 B，当且仅当 `A.ownership.kind === "task" && A.ownership.taskId === B.id`；
 * - 递归遍历多层级归属树（子任务、孙任务……），用 `visited` 防止异常环路；
 * - 只返回仍处于非终态（`runnable` / `running` / `waiting`）的后代任务 ID（不包含 `ownerTaskId` 本身）。
 */
export function collectCascadeCancellations(
	ownerTaskId: TaskId,
	tasks: ReadonlyMap<TaskId, TaskRecord>,
): TaskId[] {
	// 先建立 ownerId -> 直接子任务列表索引，再从 ownerTaskId 广度优先遍历整棵归属子树。
	const childrenByOwner = new Map<TaskId, TaskRecord[]>();
	for (const task of tasks.values()) {
		if (task.ownership.kind === "task") {
			const list = childrenByOwner.get(task.ownership.taskId) ?? [];
			list.push(task);
			childrenByOwner.set(task.ownership.taskId, list);
		}
	}

	const result: TaskId[] = [];
	const visited = new Set<TaskId>([ownerTaskId]);
	const queue: TaskId[] = [ownerTaskId];

	while (queue.length > 0) {
		const currentOwner = queue.shift();
		if (!currentOwner) continue;
		const children = childrenByOwner.get(currentOwner) ?? [];
		for (const child of children) {
			if (visited.has(child.id)) continue;
			visited.add(child.id);
			if (!isTerminalTaskStatus(child.status)) {
				result.push(child.id);
			}
			// 即使中间层已经终结，仍继续检查其下是否遗留未终结的孙任务。
			queue.push(child.id);
		}
	}

	return result;
}
