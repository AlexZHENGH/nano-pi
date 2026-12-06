import { applyImmutable, type JsonValue } from "nano-chord/delta";
import { docStorageKey } from "../documents.ts";
import type {
	Commit,
	ConversationId,
	ConversationRecord,
	DocDefinition,
	DocRevision,
	EntryRecord,
} from "../types.ts";

/**
 * 沿对话的分叉血缘链（`parentId` + `forkCommit`），解析截至 `asOfCommit`（含）的完整有序条目列表。
 *
 * 规则：
 * 1. 先检查目标对话是否存在，不存在时抛出错误；
 * 2. 从目标对话出发沿 `parentId` 向上追溯到根对话，为每一层计算其有效上界 `bound`：
 *    - 目标对话自身的上界为 `asOfCommit`；
 *    - 每向父对话走一层，上界收敛为 `Math.min(bound, child.forkCommit)`；
 * 3. 按“根对话 → … → 目标对话”的顺序收集每层中 `entry.commit <= bound` 的条目并返回浅拷贝数组。
 */
export function resolveConversationEntries(
	conversations: ReadonlyMap<ConversationId, ConversationRecord>,
	entriesByConversation: ReadonlyMap<ConversationId, readonly EntryRecord[]>,
	conversationId: ConversationId,
	asOfCommit: Commit,
): EntryRecord[] {
	// 1. 沿 parentId 向上收集 (conversationId, bound) 链，同时用 visited 防止异常环路。
	const segments: { readonly id: ConversationId; readonly bound: Commit }[] = [];
	const visited = new Set<ConversationId>();
	let currentId: ConversationId | undefined = conversationId;
	let bound = asOfCommit;

	while (currentId !== undefined) {
		if (visited.has(currentId)) {
			throw new Error(`检测到循环分叉血缘：对话 "${currentId}"。`);
		}
		visited.add(currentId);

		const record = conversations.get(currentId);
		if (!record) {
			throw new Error(`对话 "${currentId}" 不存在。`);
		}
		segments.push({ id: record.id, bound });

		if (record.parentId === undefined) {
			break;
		}
		if (record.forkCommit === undefined) {
			throw new Error(`分叉对话 "${record.id}" 缺少 forkCommit。`);
		}
		bound = Math.min(bound, record.forkCommit);
		currentId = record.parentId;
	}

	// 2. 反转血缘链，按“最老祖先 → 当前对话”顺序过滤并拼接各自有效上界内的条目。
	segments.reverse();
	const result: EntryRecord[] = [];
	for (const segment of segments) {
		const entries = entriesByConversation.get(segment.id) ?? [];
		for (const entry of entries) {
			if (entry.commit <= segment.bound) {
				result.push(entry);
			}
		}
	}
	return result;
}

/**
 * 在有序修订数组中，找出 `commit <= targetCommit` 的前缀，
 * 从该前缀里最后一条 `kind === "base"` 完整快照出发，顺序重放其后的 `kind === "delta"` 补丁。
 * 若前缀中不存在任何修订，返回 `undefined`。
 */
function replayRevisionsAtOrBefore<TValue extends JsonValue>(
	revisions: readonly DocRevision[] | undefined,
	targetCommit: Commit,
): TValue | undefined {
	if (!revisions || revisions.length === 0) return undefined;

	// 1. 从后往前定位最后一条 commit <= targetCommit 的修订索引。
	let lastIdx = -1;
	for (let i = revisions.length - 1; i >= 0; i -= 1) {
		const rev = revisions[i];
		if (rev && rev.commit <= targetCommit) {
			lastIdx = i;
			break;
		}
	}
	if (lastIdx === -1) return undefined;

	// 2. 从 lastIdx 往前找最近一条 kind === "base" 作为重放起点。
	let baseIdx = -1;
	for (let i = lastIdx; i >= 0; i -= 1) {
		const rev = revisions[i];
		if (rev && rev.kind === "base") {
			baseIdx = i;
			break;
		}
	}
	if (baseIdx === -1) {
		throw new Error(`文档修订序列缺少 base 基准快照（目标提交 #${targetCommit}）。`);
	}

	// 3. 深拷贝基准快照后，按序应用 (baseIdx, lastIdx] 之间的全部 delta 补丁。
	const baseRev = revisions[baseIdx];
	if (!baseRev || baseRev.kind !== "base") {
		throw new Error(`文档修订序列缺少 base 基准快照（目标提交 #${targetCommit}）。`);
	}
	let value: JsonValue = structuredClone(baseRev.value);
	for (let i = baseIdx + 1; i <= lastIdx; i += 1) {
		const rev = revisions[i];
		if (rev && rev.kind === "delta") {
			value = applyImmutable(value, rev.ops);
		}
	}
	return value as TValue;
}

/**
 * 在版本化文档历史中，按目标提交号 `targetCommit`（含）还原文档快照。
 *
 * 规则：
 * 1. 先在 `docRevisions` 中查找 `(def.name, scopeKey)` 下所有 `rev.commit <= targetCommit` 的前缀修订；
 * 2. 若命中，找到该前缀中最后一个 `kind === "base"` 的完整快照，再使用 `nano-chord/delta` 的
 *    `applyImmutable()` 顺序重放其后的所有 `kind === "delta"` 补丁，返回还原结果的深拷贝；
 * 3. 若未命中，且 `def.scope === "conversation"` 且 `def.fork === "asOf"`：
 *    查出当前对话记录；若存在 `parentId` 且 `forkCommit !== undefined`，
 *    将查询上界收敛为 `Math.min(targetCommit, conv.forkCommit)` 并继续向父对话查找；
 * 4. 沿整条血缘链均未找到任何版本时，返回 `structuredClone(def.initial())`。
 */
export function resolveDocValueAsOf<TValue extends JsonValue>(
	conversations: ReadonlyMap<ConversationId, ConversationRecord>,
	docRevisions: ReadonlyMap<string, readonly DocRevision[]>,
	def: DocDefinition<TValue>,
	scopeKey: string,
	targetCommit: Commit,
): TValue {
	// 先查当前 scopeKey 在 <= targetCommit 下的最新修订；未命中且启用 fork: "asOf" 时沿父对话递归回溯。
	const visited = new Set<string>();
	let currentKey: string | undefined = scopeKey;
	let bound = targetCommit;

	while (currentKey !== undefined) {
		if (visited.has(currentKey)) {
			break;
		}
		visited.add(currentKey);

		const revisions = docRevisions.get(docStorageKey(def.name, currentKey));
		const replayed = replayRevisionsAtOrBefore<TValue>(revisions, bound);
		if (replayed !== undefined) {
			return replayed;
		}

		// 只有 conversation 作用域且显式声明 fork: "asOf" 的文档才沿父血缘继承。
		if (def.scope !== "conversation" || def.fork !== "asOf") {
			break;
		}
		const conv = conversations.get(currentKey);
		if (!conv || conv.parentId === undefined || conv.forkCommit === undefined) {
			break;
		}
		bound = Math.min(bound, conv.forkCommit);
		currentKey = conv.parentId;
	}

	return structuredClone(def.initial());
}
