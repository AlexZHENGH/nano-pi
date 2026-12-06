import type { EntryRecord } from "../types.ts";

/**
 * 在断线重连触发 `gap: true` 后，将客户端当前已持有的条目列表与服务端权威区间合并对齐。
 *
 * 规则：
 * 1. `currentEntries` 可能包含客户端先前通过 `loadEarlier()` 向上翻页加载的历史条目；
 * 2. `authoritativeEntries` 是从 `Session` 拉取的断线期间（含尾部最新）的权威条目列表；
 * 3. 以 `entry.id` 为唯一键去重（同 ID 以权威版本为准），再按 `entry.commit` 升序排列
 *    （同一 `commit` 内的条目保持原有相对顺序）；
 * 4. 返回新的有序 `EntryRecord[]`（不原地修改入参数组）。
 */
export function reconcileTranscriptGap(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	currentEntries: readonly EntryRecord[],
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	authoritativeEntries: readonly EntryRecord[],
): EntryRecord[] {
	// 以 entry.id 去重合并历史分页与权威区间，并按 commit 升序稳定排序。
	// TODO: 实现断线重连后的转录本无损补洞合并
	throw new Error("请先实现 reconcileTranscriptGap() 中的转录本补洞合并。");
}
