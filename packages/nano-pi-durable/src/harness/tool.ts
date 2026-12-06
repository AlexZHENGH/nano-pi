import type { JsonValue } from "nano-chord/delta";
import { defineTask } from "../tasks.ts";
import type { ConversationId, EntryId } from "../types.ts";
import type { BeforeToolDecision, BeforeToolHook, ToolCallInvocation, ToolHooks } from "./types.ts";

/** `ToolTask` 的输入载荷。 */
export type ToolTaskInput = {
	readonly conversationId: ConversationId;
	readonly toolCallId: string;
	readonly toolName: string;
	readonly arguments: Record<string, JsonValue>;
	/** 为 `true` 时表示由 `api.executeTool()` 派生的嵌套子调用，不向对话提交线写入顶层 `ToolResultEntry`。 */
	readonly nested?: boolean;
};

/** `ToolTask` 的终态输出（区分顶层模型调用与嵌套子调用）。 */
export type ToolTaskResult =
	| {
			readonly kind: "model";
			readonly entryId: EntryId;
			readonly isError: boolean;
	  }
	| {
			readonly kind: "nested";
			readonly output: string;
			readonly isError: boolean;
	  };

/**
 * 内置工具执行任务标识符（`pi.tool`）。
 *
 * 扩展通过 `hook(ToolTask, { beforeTool })` 为所有工具调用挂载执行前守卫；
 * `Harness` 在启动时会用绑定了当前会话与注册表的可执行阶段覆盖其运行体。
 */
export const ToolTask = defineTask<ToolTaskInput, null, ToolTaskResult, ToolHooks>("pi.tool", {
	initialPhase: "execute",
	phases: {
		execute() {
			throw new Error("ToolTask 必须通过 Harness 注册并运行。");
		},
	},
});

/**
 * 按注册顺序串行执行所有 `beforeTool` 守卫钩子。
 *
 * 规则：
 * - 依次调用每个钩子；
 * - 一旦某个钩子返回 `{ allow: false, reason }`，立即短路返回该拦截结果，不再调用后续钩子；
 * - 全部钩子均返回 `{ allow: true }`（或钩子列表为空）时，返回 `{ allow: true }`。
 */
export async function runBeforeToolHooks(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	hooks: readonly BeforeToolHook[],
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	call: ToolCallInvocation,
): Promise<BeforeToolDecision> {
	// 逐个执行 beforeTool 钩子，遇拒绝立即短路返回。
	// TODO: 实现 beforeTool 守卫链的串行求值与短路拦截
	throw new Error("请先实现 runBeforeToolHooks() 中的工具守卫拦截链。");
}
