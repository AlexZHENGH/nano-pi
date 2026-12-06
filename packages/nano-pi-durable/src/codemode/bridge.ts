import type { CodemodeStoreWrites, CodemodeTool } from "@earendil-works/pi-codemode";
import type { JsonValue } from "nano-chord/delta";
import type { ToolExecutionApi } from "../harness/types.ts";

/** `CodemodeStoreDoc` 持久化的对话级键值表。 */
export type CodemodeStoreData = { [key: string]: JsonValue };

/**
 * 将 `api.registry` 中已注册的业务工具（排除 `codemode` 自身）桥接为 `CodemodeTool[]`。
 *
 * 规则：
 * 1. 遍历 `api.registry.tools()`，跳过 `tool.name === "codemode"`（防止沙箱递归自调用）；
 * 2. 对每个工具构造 `CodemodeTool`，保留 `name`、`description` 与 `inputSchema: tool.parameters`；
 * 3. 在 `execute(rawArgs, { signal })` 回调中：
 *    - 调用 `api.executeTool(tool.name, normalizedArgs, { signal })`，向 `Scheduler` 派生归属于当前 `codemode` 父任务的持久化嵌套 `ToolTask`（完整经过 Schema 校验、`beforeTool` 守卫链与级联取消）；
 *    - 若 `result.isError` 为 `true`，抛出 `new Error(result.output)`，让沙箱内脚本可通过 `try/catch` 感知，且绝对无法绕过安全边界；
 *    - 否则返回 `result.output`。
 */
export function bridgeToolsForCodemode(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	api: ToolExecutionApi,
): CodemodeTool[] {
	// 把除 codemode 外的工具包装为 CodemodeTool，并通过 api.executeTool() 派生嵌套子 ToolTask。
	// TODO: 实现 Codemode 嵌套工具调用的安全桥接
	throw new Error("请先实现 bridgeToolsForCodemode() 中的沙箱工具桥接。");
}

/**
 * 将 `CodemodeSandbox` 成功执行后返回的 `storeWrites`（`set` / `delete`）不可变合并到当前文档快照中。
 *
 * 规则：
 * 1. 浅拷贝 `current` 为新对象 `next`（不原地修改入参）；
 * 2. 先删除 `writes.delete` 中列出的所有键；
 * 3. 再将 `writes.set` 中的每个键值对写入 `next`（可深拷贝隔离引用）；
 * 4. 返回合并后的新 `CodemodeStoreData`。
 */
export function applyCodemodeStoreWrites(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	current: CodemodeStoreData,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	writes: CodemodeStoreWrites,
): CodemodeStoreData {
	// 不可变应用 writes.delete 与 writes.set，产出新的 CodemodeStoreDoc 快照。
	// TODO: 实现 Codemode storeWrites 的不可变状态合并
	throw new Error("请先实现 applyCodemodeStoreWrites() 中的持久化状态合并。");
}
