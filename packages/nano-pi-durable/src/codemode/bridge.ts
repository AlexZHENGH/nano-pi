import { randomUUID } from "node:crypto";
import type { CodemodeStoreWrites, CodemodeTool } from "@earendil-works/pi-codemode";
import type { JsonValue } from "nano-chord/delta";
import { executeRegisteredTool } from "../harness/registry.ts";
import type { RegistrySnapshot } from "../harness/types.ts";
import type { Session } from "../session/session.ts";
import type { ConversationId } from "../types.ts";

/** `CodemodeStoreDoc` 持久化的对话级键值表。 */
export type CodemodeStoreData = { [key: string]: JsonValue };

/**
 * 将 `RegistrySnapshot` 中已注册的业务工具（排除 `codemode` 自身）桥接为 `CodemodeTool[]`。
 *
 * 规则：
 * 1. 遍历 `snapshot.tools()`，跳过 `tool.name === "codemode"`（防止沙箱递归自调用）；
 * 2. 对每个工具构造 `CodemodeTool`，保留 `name`、`description` 与 `inputSchema: tool.parameters`；
 * 3. 在 `execute(rawArgs, { signal })` 回调中：
 *    - 调用 `executeRegisteredTool(snapshot, { toolCallId, toolName: tool.name, arguments: normalizedArgs, conversationId }, { conversationId, callId: toolCallId, session, registry: snapshot, signal })`；
 *    - 若 `result.isError` 为 `true`，抛出 `new Error(result.output)`，让沙箱内脚本可通过 `try/catch` 感知，且绝对无法绕过安全边界；
 *    - 否则返回 `result.output`。
 */
export function bridgeToolsForCodemode(
	snapshot: RegistrySnapshot,
	session: Session,
	conversationId: ConversationId,
): CodemodeTool[] {
	// 把除 codemode 外的工具包装为 CodemodeTool，并在嵌套调用时强制走参数校验与 ToolTask 的 beforeTool 守卫链。
	const bridged: CodemodeTool[] = [];
	for (const { tool } of snapshot.tools()) {
		if (tool.name === "codemode") {
			continue;
		}
		bridged.push({
			name: tool.name,
			description: tool.description,
			inputSchema: tool.parameters as unknown as { [key: string]: unknown },
			async execute(rawArgs, { signal }) {
				const normalizedArgs =
					rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
						? (rawArgs as Record<string, unknown>)
						: {};
				const toolCallId = `codemode-${randomUUID()}`;
				const result = await executeRegisteredTool(
					snapshot,
					{
						toolCallId,
						toolName: tool.name,
						arguments: normalizedArgs,
						conversationId,
					},
					{
						conversationId,
						callId: toolCallId,
						session,
						registry: snapshot,
						signal,
					},
				);
				if (result.isError) {
					throw new Error(result.output);
				}
				return result.output;
			},
		});
	}
	return bridged;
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
	current: CodemodeStoreData,
	writes: CodemodeStoreWrites,
): CodemodeStoreData {
	// 不可变应用 writes.delete 与 writes.set，产出新的 CodemodeStoreDoc 快照。
	const next: CodemodeStoreData = { ...current };
	for (const key of writes.delete) {
		delete next[key];
	}
	for (const [key, value] of Object.entries(writes.set)) {
		next[key] = structuredClone(value) as JsonValue;
	}
	return next;
}
