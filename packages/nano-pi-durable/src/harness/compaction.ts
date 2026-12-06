import {
	AssistantEntry,
	type AssistantEntryData,
	CompactionEntry,
	type CompactionEntryData,
	type CompactionReason,
	ResetEntry,
	type ResetEntryData,
	ToolResultEntry,
	type ToolResultEntryData,
	UserEntry,
	type UserEntryData,
} from "../entries.ts";
import { defineTask } from "../tasks.ts";
import type { ConversationId, EntryId, EntryRecord } from "../types.ts";
import type { RegistrySnapshot } from "./types.ts";

/**
 * 持久化上下文压缩配置。
 *
 * 沿用官方 `@earendil-works/pi-durable` `CompactionSettings` 的三级水位线概念，字段按教学精简：
 * 为与 `nano-pi-ai` 的精简 `Model` 解耦，改由配置显式提供可选的 `contextWindow`（默认 `128_000`），
 * 并省略官方按模型覆盖的 `modelOverrides` 与对话级覆盖。
 *
 * 三级水位线定义：
 * - 超过 `contextWindow - reserveTokens - backgroundTokens`：后台异步压缩（不阻塞当前回合）；
 * - 超过 `contextWindow - reserveTokens`：阻塞等待压缩落盘后再发送模型请求；
 * - 压缩后尾部保留约 `keepRecentTokens` 的完整原始条目。
 */
export type CompactionSettings = {
	/** 是否启用自动阈值与溢出压缩，默认 `true`。 */
	readonly enabled?: boolean;
	/** 可选的上下文窗口上限（token）；省略时默认 `128_000`。 */
	readonly contextWindow?: number;
	/** 阻塞压缩的预留空间（token）。 */
	readonly reserveTokens: number;
	/** 压缩后逐字保留的尾部最近上下文大小（token）。 */
	readonly keepRecentTokens: number;
	/** 后台非阻塞压缩的提前量（token）；设为 `0` 关闭后台自动压缩。 */
	readonly backgroundTokens: number;
};

/** 传给 `beforeCompact` 扩展钩子的只读压缩上下文。 */
export type BeforeCompactContext = {
	readonly conversationId: ConversationId;
	readonly reason: CompactionReason;
	readonly entriesToSummarize: readonly EntryRecord[];
	readonly firstKeptEntryId: EntryId;
	readonly instructions?: string;
};

/**
 * `beforeCompact` 扩展钩子的决策结果：
 * - `{ kind: "summary", summary }`：用自定义摘要接管模型总结（不消耗模型请求）；
 * - `{ kind: "decline" }`：拒绝本次压缩；
 * - `undefined`：放行，交由后续钩子或默认摘要模型处理。
 */
export type BeforeCompactDecision =
	| { readonly kind: "summary"; readonly summary: string }
	| { readonly kind: "decline" }
	| undefined;

/** 在 `CompactionTask` 调用摘要模型前触发的扩展钩子。 */
export type BeforeCompactHook = (
	ctx: BeforeCompactContext,
) => Promise<BeforeCompactDecision> | BeforeCompactDecision;

/** `CompactionTask` 对外暴露的钩子映射（通过 `hook(CompactionTask, { beforeCompact })` 挂载）。 */
export type CompactionHooks = {
	readonly beforeCompact: BeforeCompactHook;
};

/** `CompactionTask` 的输入载荷。 */
export type CompactionInput = {
	readonly conversationId: ConversationId;
	readonly reason: CompactionReason;
	readonly instructions?: string;
};

/**
 * 内置持久化上下文压缩任务标识符（`pi.compaction`）。
 *
 * 扩展通过 `hook(CompactionTask, { beforeCompact })` 介入摘要生成（提供自定义摘要或拒绝压缩）；
 * `Harness` 在启动时会用绑定了当前会话、模型与注册表的三阶段执行体（`select` → `summarize` → `place`）覆盖其运行体。
 */
export const CompactionTask = defineTask<
	CompactionInput,
	unknown,
	CompactionTaskOutput,
	CompactionHooks
>("pi.compaction", {
	initialPhase: "select",
	phases: {
		select() {
			throw new Error("CompactionTask 必须通过 Harness 注册并运行。");
		},
	},
});

/** 依次执行所有通过 `hook(CompactionTask, { beforeCompact })` 注册的压缩前钩子，首个返回非 `undefined` 的决策生效。 */
export async function runBeforeCompactHooks(
	snapshot: RegistrySnapshot,
	ctx: BeforeCompactContext,
): Promise<BeforeCompactDecision> {
	for (const handlers of snapshot.hooksFor(CompactionTask)) {
		if (!handlers.beforeCompact) {
			continue;
		}
		const decision = await handlers.beforeCompact(ctx);
		if (decision !== undefined) {
			return decision;
		}
	}
	return undefined;
}

/** 一次压缩切点选择的结果。 */
export type CompactionCut = {
	/** 需要被压缩总结的较早条目切片。 */
	readonly entriesToSummarize: readonly EntryRecord[];
	/** 第一条逐字保留的原始条目 ID（写入 `CompactionEntry.data.firstKeptEntryId`）。 */
	readonly firstKeptEntryId: EntryId;
	/** 选择切点时活跃上下文的最后一条条目 ID，用于落盘时检测是否过时。 */
	readonly tailEntryId: EntryId;
};

/** `CompactionTask` 终结后的结构化结果。 */
export type CompactionTaskOutput = {
	readonly status: "placed" | "skipped" | "stale";
	readonly reason: CompactionReason;
	readonly summarizedCount: number;
	readonly entryId?: EntryId;
};

/** 经过 `ResetEntry` 与 `CompactionEntry` 截断后的模型活跃上下文视图。 */
export type CompactedContextView = {
	/** 若当前活跃上下文以压缩摘要开头，则指向最新的 `CompactionEntry`。 */
	readonly head?: EntryRecord<CompactionEntryData>;
	/** 若当前活跃上下文以非破坏性重置开头，则保存其交接文本。 */
	readonly handoff?: string;
	/** 摘要或重置之后、逐字保留的原始对话条目列表。 */
	readonly keptEntries: readonly EntryRecord[];
};

/**
 * 粗略估算单条持久条目占用的 token 数。
 *
 * 为保持离线确定性与零外部 tokenizer 依赖，采用 `Math.ceil(chars / 3)` 的轻量估算，
 * 在中英文混合对话下与真实 token 量级保持一致。
 */
export function estimateEntryTokens(entry: EntryRecord): number {
	let textLength = 0;
	if (entry.type === UserEntry.type) {
		textLength = (entry.data as UserEntryData).content.length;
	} else if (entry.type === AssistantEntry.type) {
		const data = entry.data as AssistantEntryData;
		textLength =
			data.content.length +
			(data.thinking?.length ?? 0) +
			JSON.stringify(data.toolCalls ?? []).length;
	} else if (entry.type === ToolResultEntry.type) {
		const data = entry.data as ToolResultEntryData;
		textLength = data.toolName.length + data.content.length;
	} else if (entry.type === ResetEntry.type) {
		textLength = (entry.data as ResetEntryData).handoff.length;
	} else if (entry.type === CompactionEntry.type) {
		textLength = (entry.data as CompactionEntryData).summary.length;
	} else {
		textLength = JSON.stringify(entry.data).length;
	}
	return Math.max(1, Math.ceil(textLength / 3));
}

/**
 * 从完整持久化条目流中构建当前模型可见的活跃上下文视图。
 *
 * 从末尾向前寻找最近一次边界条目：
 * - 若先遇到 `ResetEntry`，则仅保留其后的条目并携带 `handoff`；
 * - 若先遇到 `CompactionEntry`，则携带该摘要作为 `head`，并从其 `firstKeptEntryId`
 *   开始保留后续对话条目（跳过更早的 `CompactionEntry` 与 `ResetEntry`）。
 */
export function buildCompactedView(entries: readonly EntryRecord[]): CompactedContextView {
	for (let i = entries.length - 1; i >= 0; i -= 1) {
		const entry = entries[i];
		if (!entry) continue;

		if (entry.type === ResetEntry.type) {
			const data = entry.data as ResetEntryData;
			const keptEntries = entries
				.slice(i + 1)
				.filter((item) => item.type !== CompactionEntry.type && item.type !== ResetEntry.type);
			return {
				handoff: data.handoff,
				keptEntries,
			};
		}

		if (entry.type === CompactionEntry.type) {
			const compaction = entry as EntryRecord<CompactionEntryData>;
			const firstKeptIndex = entries.findIndex(
				(item) => item.id === compaction.data.firstKeptEntryId,
			);
			const startIndex = firstKeptIndex >= 0 ? firstKeptIndex : i + 1;
			const keptEntries = entries
				.slice(startIndex)
				.filter((item) => item.type !== CompactionEntry.type && item.type !== ResetEntry.type);
			return {
				head: compaction,
				keptEntries,
			};
		}
	}

	return {
		keptEntries: entries.filter(
			(item) => item.type !== CompactionEntry.type && item.type !== ResetEntry.type,
		),
	};
}

/** 估算当前活跃上下文视图（含摘要/交接与保留条目）的总 token 数。 */
export function estimateActiveContextTokens(entries: readonly EntryRecord[]): number {
	const view = buildCompactedView(entries);
	let total = 0;
	if (view.head) {
		total += estimateEntryTokens(view.head);
	}
	if (view.handoff) {
		total += Math.max(1, Math.ceil(view.handoff.length / 3));
	}
	for (const entry of view.keptEntries) {
		total += estimateEntryTokens(entry);
	}
	return total;
}

/**
 * 教学用近似判定：根据模型错误信息判断是否属于供应商返回的上下文窗口溢出。
 *
 * 与官方的差异：官方 `@earendil-works/pi-durable` 复用 `@earendil-works/pi-ai/utils/overflow`
 * 的 `isContextOverflow(message)`，除检查 `stopReason === "error"` 与错误文本外，还覆盖
 * “静默溢出”（`usage.input` 超出窗口）以及 “`length` 停止且零输出”两类场景；课程版为保持模块解耦，
 * 仅针对典型溢出错误短语做近似匹配。
 */
export function isContextOverflowError(errorMessage: string | undefined): boolean {
	if (!errorMessage) return false;
	const normalized = errorMessage.toLowerCase();
	return (
		normalized.includes("prompt is too long") ||
		normalized.includes("context_length_exceeded") ||
		normalized.includes("maximum context length") ||
		normalized.includes("context window exceeded") ||
		normalized.includes("exceeds the context window") ||
		normalized.includes("too many tokens")
	);
}

/**
 * 为当前对话选择上下文压缩切点（`entriesToSummarize` 与 `firstKeptEntryId`）。
 *
 * 规则：
 * 1. 先调用 `buildCompactedView(entries)` 拿到当前活跃条目 `keptEntries`；
 * 2. 若 `keptEntries.length < 2`，说明没有足够可压缩的历史，返回 `undefined`；
 * 3. 从尾部向前累加 `estimateEntryTokens(entry)`，直到累计 token 达到或超过 `keepRecentTokens`，
 *    找到保留窗口起点 `cutIndex`（至少保留最后 1 条）；
 * 4. **工具配对完整性**：若 `keptEntries[cutIndex]` 是 `ToolResultEntry`，说明切点落在了
 *    `assistant(toolCalls)` 与 `toolResult` 之间，必须将 `cutIndex` 继续向前移动，
 *    直到越过所有相邻的 `ToolResultEntry` 及其前置的 `AssistantEntry`，避免模型收到孤立的工具结果；
 * 5. 若最终 `cutIndex <= 0`，表示无可摘要的早期条目，返回 `undefined`；
 * 6. 否则返回 `{ entriesToSummarize, firstKeptEntryId, tailEntryId }`。
 */
export function selectCompactionCut(
	entries: readonly EntryRecord[],
	keepRecentTokens: number,
): CompactionCut | undefined {
	const view = buildCompactedView(entries);
	const kept = view.keptEntries;
	if (kept.length < 2) {
		return undefined;
	}

	// 从尾部向前累加估算 token，确保至少保留最后 1 条原始条目。
	let accTokens = 0;
	let cutIndex = kept.length - 1;
	for (let i = kept.length - 1; i >= 0; i -= 1) {
		const entry = kept[i];
		if (!entry) continue;
		accTokens += estimateEntryTokens(entry);
		cutIndex = i;
		if (accTokens >= keepRecentTokens) {
			break;
		}
	}

	// 工具配对保护：若切点落在 ToolResultEntry 上，持续前移越过所有连续工具结果，
	// 使 cutIndex 稳稳落在对应的前置 AssistantEntry(toolCalls) 上，保留完整配对。
	while (cutIndex > 0 && kept[cutIndex]?.type === ToolResultEntry.type) {
		cutIndex -= 1;
	}

	if (cutIndex <= 0) {
		return undefined;
	}

	const firstKept = kept[cutIndex];
	const tail = kept[kept.length - 1];
	if (!firstKept || !tail) {
		return undefined;
	}

	return {
		entriesToSummarize: kept.slice(0, cutIndex),
		firstKeptEntryId: firstKept.id,
		tailEntryId: tail.id,
	};
}

/**
 * 判定一次后台或手动压缩的落盘是否已经过时（`stale`）。
 *
 * 在 `CompactionTask` 执行摘要模型的这段时间里，前台对话可能继续推进、被重置，
 * 或另一条更靠后的压缩已经抢先落盘。落盘前必须在同一提交事务里校验：
 * 1. 若 `firstKeptEntryId` 在 `entries` 中找不到，返回 `true`；
 * 2. 找到 `expectedTailEntryId` 在 `entries` 中的位置 `tailIndex`（若找不到则从头扫描），
 *    检查其后的所有新增条目：
 *    - 若出现任何 `ResetEntry`（上下文已重置），返回 `true`；
 *    - 若出现更新的 `CompactionEntry`，比较它的 `firstKeptEntryId` 在 `entries` 中的下标：
 *      若新压缩的保留起点下标 `>=` 本次 `firstKeptEntryId` 的下标（说明已有同等或更靠后的切点生效），返回 `true`；
 * 3. 其余情况返回 `false`，允许本次摘要安全落盘。
 */
export function isCompactionPlacementStale(
	entries: readonly EntryRecord[],
	expectedTailEntryId: EntryId,
	firstKeptEntryId: EntryId,
): boolean {
	const targetKeepIdx = entries.findIndex((entry) => entry.id === firstKeptEntryId);
	if (targetKeepIdx < 0) {
		return true;
	}

	const tailIdx = entries.findIndex((entry) => entry.id === expectedTailEntryId);
	const scanStart = tailIdx >= 0 ? tailIdx + 1 : 0;

	for (let i = scanStart; i < entries.length; i += 1) {
		const entry = entries[i];
		if (!entry) continue;

		if (entry.type === ResetEntry.type) {
			return true;
		}
		if (entry.type === CompactionEntry.type) {
			const data = entry.data as CompactionEntryData;
			const otherKeepIdx = entries.findIndex((item) => item.id === data.firstKeptEntryId);
			if (otherKeepIdx >= targetKeepIdx) {
				return true;
			}
		}
	}

	return false;
}
