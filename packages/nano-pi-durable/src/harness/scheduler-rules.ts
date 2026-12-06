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
export function isWaitSatisfied(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	wait: TaskWait,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	tasks: ReadonlyMap<TaskId, TaskRecord>,
): boolean {
	// 按 wait.kind 分别检查 allSettled 与 anySettled 条件，注意空数组直接视为已满足。
	// TODO: 实现 allSettled / anySettled 等待条件求值
	throw new Error("请先实现 isWaitSatisfied() 中的等待条件求值。");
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
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	ownerTaskId: TaskId,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	tasks: ReadonlyMap<TaskId, TaskRecord>,
): TaskId[] {
	// 从 ownerTaskId 出发广度或深度优先遍历所有 ownership.kind === "task" 的归属后代，过滤出未终结任务。
	// TODO: 实现多层级 ownership 级联取消收集
	throw new Error("请先实现 collectCascadeCancellations() 中的归属级联取消收集。");
}
