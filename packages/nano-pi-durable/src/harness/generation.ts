import type { PersistedToolCall } from "../entries.ts";
import { defineTask } from "../tasks.ts";
import type { ConversationId, EntryId } from "../types.ts";
import type { GenerationHooks } from "./types.ts";

/** `GenerationTask` 的输入载荷。 */
export type GenerationInput = {
	readonly conversationId: ConversationId;
	readonly submissionId: string;
};

/** `GenerationTask` 的终态输出。 */
export type GenerationResult = {
	readonly entryId: EntryId;
	readonly toolCalls: readonly PersistedToolCall[];
};

/**
 * 内置模型生成任务标识符（`pi.generation`）。
 *
 * 扩展可通过 `hook(GenerationTask, { beforeGenerate })` 观察或介入模型调用前阶段；
 * `Harness` 在启动时会用绑定了当前模型与会话的可执行阶段覆盖其运行体。
 */
export const GenerationTask = defineTask<GenerationInput, null, GenerationResult, GenerationHooks>(
	"pi.generation",
	{
		initialPhase: "generate",
		phases: {
			generate() {
				throw new Error("GenerationTask 必须通过 Harness 注册并运行。");
			},
		},
	},
);
