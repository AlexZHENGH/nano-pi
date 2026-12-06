import type { JsonValue } from "nano-chord/delta";
import type { EntryDefinition, EntryRecord } from "./types.ts";

/**
 * 定义一种类型化的对话条目。
 *
 * 提供条目类型标识与 `is()` 类型守卫，用于在读取 `EntryRecord` 时安全收窄 `data` 类型。
 *
 * @param type 条目类型标识（如 `"pi.user"`、`"pi.assistant"`），在会话内唯一区分不同结构。
 * @returns 可传给 `tx.appendEntry()` 与 `tx.entry()` 的条目定义。
 */
export function defineEntry<TData extends JsonValue>(type: string): EntryDefinition<TData> {
	if (typeof type !== "string" || type.length === 0) {
		throw new TypeError("Entry type must be a non-empty string");
	}
	return {
		type,
		is: (entry: EntryRecord | undefined): entry is EntryRecord<TData> =>
			entry !== undefined && entry.type === type,
	};
}

/** 持久化在助手条目中的单条工具调用请求。 */
export type PersistedToolCall = {
	readonly id: string;
	readonly name: string;
	readonly arguments: Record<string, JsonValue>;
};

/** 内置用户输入条目的数据结构。 */
export type UserEntryData = {
	readonly content: string;
};

/** 内置助手回复条目的数据结构。 */
export type AssistantEntryData = {
	readonly content: string;
	readonly thinking?: string;
	readonly toolCalls?: PersistedToolCall[];
	readonly stopReason?: string;
};

/** 内置工具执行结果条目的数据结构。 */
export type ToolResultEntryData = {
	readonly toolCallId: string;
	readonly toolName: string;
	readonly content: string;
	readonly isError: boolean;
};

/** 内置上下文重置条目的数据结构（非破坏性 `reset(handoff)`）。 */
export type ResetEntryData = {
	readonly handoff: string;
};

/** 内置用户消息条目定义。 */
export const UserEntry = defineEntry<UserEntryData>("pi.user");

/** 内置助手回复条目定义。 */
export const AssistantEntry = defineEntry<AssistantEntryData>("pi.assistant");

/** 内置工具结果条目定义。 */
export const ToolResultEntry = defineEntry<ToolResultEntryData>("pi.tool-result");

/** 内置非破坏性上下文重置条目定义。 */
export const ResetEntry = defineEntry<ResetEntryData>("pi.reset");

/** 触发上下文压缩的四类原因。 */
export type CompactionReason = "background" | "threshold" | "overflow" | "manual";

/**
 * 持久化上下文压缩条目的数据结构：
 * - `summary`：压缩生成的阶段性摘要文本；
 * - `firstKeptEntryId`：摘要之后第一条继续保留的原文条目 ID（相当于官方 `head` 锚点）；
 * - `reason`：触发此次压缩的原因。
 */
export type CompactionEntryData = {
	readonly summary: string;
	readonly firstKeptEntryId: string;
	readonly reason: CompactionReason;
	readonly summarizedCount: number;
};

/** 内置持久化上下文压缩条目定义（`pi.compaction`）。 */
export const CompactionEntry = defineEntry<CompactionEntryData>("pi.compaction");
