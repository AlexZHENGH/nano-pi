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

/** 内置用户输入条目的数据结构。 */
export type UserEntryData = {
	readonly content: string;
};

/** 内置助手回复条目的数据结构。 */
export type AssistantEntryData = {
	readonly content: string;
	readonly thinking?: string;
};

/** 内置用户消息条目定义。 */
export const UserEntry = defineEntry<UserEntryData>("pi.user");

/** 内置助手回复条目定义。 */
export const AssistantEntry = defineEntry<AssistantEntryData>("pi.assistant");
