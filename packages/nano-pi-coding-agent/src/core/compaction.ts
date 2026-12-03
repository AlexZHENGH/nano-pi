import type { AgentMessage, StreamFn } from "nano-pi-agent-core";
import { type AssistantMessage, type Context, contentText, type Model } from "nano-pi-ai";
import type { SessionEntry } from "./session-manager.ts";
import { type CompactionSettings, DEFAULT_COMPACTION_SETTINGS } from "./settings.ts";

/**
 * 压缩摘要注入回模型上下文时的前缀，与官方 `pi-coding-agent` 保持一致。
 */
export const COMPACTION_SUMMARY_PREFIX = `The conversation history before this point was compacted into the following summary:

<summary>
`;

/**
 * 压缩摘要注入回模型上下文时的后缀，与官方 `pi-coding-agent` 保持一致。
 */
export const COMPACTION_SUMMARY_SUFFIX = `
</summary>`;

/** 序列化待总结对话时，单条 `toolResult` 最多保留的字符数（与官方 `pi-coding-agent` 一致）。 */
export const TOOL_RESULT_MAX_CHARS = 2000;

/** 摘要请求专用系统提示词（与官方 `pi-coding-agent` 保持一致）。 */
export const SUMMARIZATION_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;

/** 首次压缩使用的结构化摘要提示词（与官方 `pi-coding-agent` 保持一致）。 */
export const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_SUMMARIZATION_INSTRUCTIONS = `Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the task expanded]

## Constraints & Preferences
- [Preserve existing, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

/** 已有前次摘要时使用的增量更新提示词（与官方 `pi-coding-agent` 保持一致）。 */
export const UPDATE_SUMMARIZATION_PROMPT = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

${UPDATE_SUMMARIZATION_INSTRUCTIONS}`;

/** Split Turn（半轮切割）第二次摘要请求使用的前缀总结提示词（与官方 `pi-coding-agent` 保持一致）。 */
export const TURN_PREFIX_SUMMARIZATION_PROMPT = `The messages above are earlier context from an ongoing conversation. Later messages are stored separately and do not need to be reconstructed.

Create a concise checkpoint of the user's request and the progress shown above. This checkpoint will be placed before the later messages so the conversation can continue with the necessary context.

## Original Request
[What did the user ask for?]

## Progress So Far
- [Key decisions and work completed in these messages]

## Context Needed to Continue
- [Information from these messages needed to understand the later work]

Only summarize information explicitly present above. Do not infer or recreate later messages.`;

/** `findCutPoint()` 的切点判定结果。 */
export type CutPointResult = {
	/** 第一条保留原文的条目下标。 */
	firstKeptEntryIndex: number;
	/** 若切点落在轮次中途（Split Turn），记录该轮起始 `user` 消息的下标；否则为 `-1`。 */
	turnStartIndex: number;
	/** 是否发生了半轮切割（切点落在 `assistant` 而非 `user` 上）。 */
	isSplitTurn: boolean;
};

/** `prepareCompaction()` 产出的待压缩切片与元数据。 */
export type CompactionPreparation = {
	firstKeptEntryId: string;
	/** 切点之前的已完成历史轮次消息（交由主摘要模板总结）。 */
	messagesToSummarize: AgentMessage[];
	/** 若发生 Split Turn，记录当前轮在切点之前的前半段消息（交由前缀摘要模板单独总结）。 */
	turnPrefixMessages: AgentMessage[];
	isSplitTurn: boolean;
	tokensBefore: number;
	previousSummary?: string;
};

/** `compact()` 与 `session.compact()` 返回的结构化压缩结果。 */
export type CompactionResult = {
	summary: string;
	firstKeptEntryId: string;
	tokensBefore: number;
};

/**
 * 粗略估算单条消息占用的 token 数（按 `chars / 4` 向上取整，与官方 `pi-coding-agent` 的启发式一致）。
 */
export function estimateTokens(message: AgentMessage): number {
	let chars = 0;
	if (message.role === "user") {
		chars =
			typeof message.content === "string"
				? message.content.length
				: contentText(message.content, "").length;
	} else if (message.role === "assistant") {
		for (const block of message.content) {
			if (block.type === "text") {
				chars += block.text.length;
			} else if (block.type === "toolCall") {
				chars += block.name.length + JSON.stringify(block.arguments).length;
			}
		}
	} else if (message.role === "toolResult") {
		chars = contentText(message.content, "").length;
	}
	return Math.ceil(chars / 4);
}

/** 截断超长工具输出并附加剩余字符数标记。 */
function truncateForSummary(text: string, maxChars: number): string {
	if (text.length <= maxChars) {
		return text;
	}
	const truncatedChars = text.length - maxChars;
	return `${text.slice(0, maxChars)}\n\n[... ${truncatedChars} more characters truncated]`;
}

/**
 * 将待总结的消息序列拍平为纯文本对话记录，防止模型误以为需要继续回答原问题。
 * 每条 `toolResult` 截断到 `TOOL_RESULT_MAX_CHARS`（2000 字符），避免工具输出撑爆摘要请求。
 */
export function serializeConversation(messages: AgentMessage[]): string {
	const parts: string[] = [];

	for (const msg of messages) {
		if (msg.role === "user") {
			const content = typeof msg.content === "string" ? msg.content : contentText(msg.content, "");
			if (content) {
				parts.push(`[User]: ${content}`);
			}
		} else if (msg.role === "assistant") {
			const toolCalls: string[] = [];
			for (const block of msg.content) {
				if (block.type === "toolCall") {
					const args = block.arguments as Record<string, unknown>;
					const argsStr = Object.entries(args)
						.map(([k, v]) => `${k}=${JSON.stringify(v)}`)
						.join(", ");
					toolCalls.push(`${block.name}(${argsStr})`);
				}
			}

			if (msg.content.some((block) => block.type === "text")) {
				parts.push(`[Assistant]: ${contentText(msg.content)}`);
			}
			if (toolCalls.length > 0) {
				parts.push(`[Assistant tool calls]: ${toolCalls.join("; ")}`);
			}
		} else if (msg.role === "toolResult") {
			const content = contentText(msg.content, "");
			if (content) {
				parts.push(`[Tool result]: ${truncateForSummary(content, TOOL_RESULT_MAX_CHARS)}`);
			}
		}
	}

	return parts.join("\n\n");
}

/**
 * 校验摘要响应是否可以安全落盘：
 * `error`、`aborted` 或 `length`（半截输出）均不可成为会话检查点。
 */
export function getSummarizationFailure(
	response: AssistantMessage,
	label: string,
): string | undefined {
	if (response.stopReason === "error") {
		return `${label} failed`;
	}
	if (response.stopReason === "aborted") {
		return `${label} was aborted`;
	}
	if (response.stopReason === "length") {
		return `${label} was truncated by maxTokens (stopReason: length)`;
	}
	return undefined;
}

/** 判断一条会话条目是否可作为合法切点（`user` 或 `assistant`，绝不落在 `toolResult` 或 `compaction` 上）。 */
export function isValidCutPointEntry(entry: SessionEntry): boolean {
	if (entry.type !== "message") {
		return false;
	}
	return entry.message.role === "user" || entry.message.role === "assistant";
}

/** 从给定下标往前找到所在轮次的起始 `user` 消息下标；找不到返回 `-1`。 */
export function findTurnStartIndex(
	entries: SessionEntry[],
	entryIndex: number,
	startIndex: number,
): number {
	for (let i = entryIndex; i >= startIndex; i--) {
		const entry = entries[i];
		if (entry?.type === "message" && entry.message.role === "user") {
			return i;
		}
	}
	return -1;
}

/**
 * 在 `entries[startIndex..endIndex)` 中从后往前累加估算 token，找到保留约 `keepRecentTokens` 的合法切点。
 * - 切点可落在 `user` 或 `assistant` 上，绝不落在 `toolResult` 上（工具结果必须紧跟其 `toolCall`）；
 * - 若切点落在 `assistant` 上，说明劈开了当前轮次（`isSplitTurn: true`），需同时返回该轮起始 `user` 的 `turnStartIndex`。
 */
export function findCutPoint(
	entries: SessionEntry[],
	startIndex: number,
	endIndex: number,
	keepRecentTokens: number,
): CutPointResult {
	// 1. 收集 [startIndex, endIndex) 内所有满足 isValidCutPointEntry() 的合法切点下标；
	const cutPoints: number[] = [];
	for (let i = startIndex; i < endIndex; i++) {
		const entry = entries[i];
		if (entry && isValidCutPointEntry(entry)) {
			cutPoints.push(i);
		}
	}
	if (cutPoints.length === 0) {
		return {
			firstKeptEntryIndex: startIndex,
			turnStartIndex: -1,
			isSplitTurn: false,
		};
	}

	// 2. 从 endIndex - 1 倒序遍历到 startIndex，累加每条 message 的 estimateTokens(entry.message)；
	let accumulatedTokens = 0;
	let cutIndex = cutPoints[0] ?? startIndex;
	for (let i = endIndex - 1; i >= startIndex; i--) {
		const entry = entries[i];
		if (!entry || entry.type !== "message") {
			continue;
		}
		accumulatedTokens += estimateTokens(entry.message);
		if (accumulatedTokens >= keepRecentTokens) {
			// 找 >= 当前下标 i 的第一个合法切点（若当前落在 toolResult，则会自然落到下一个合法切点或前面的 assistant）。
			for (const candidate of cutPoints) {
				if (candidate >= i) {
					cutIndex = candidate;
					break;
				}
			}
			break;
		}
	}

	// 3. 检查 entries[cutIndex]：如果不是 user 消息，则 isSplitTurn = true，回溯该轮起始 user 下标。
	const cutEntry = entries[cutIndex];
	const isUserMessage = cutEntry?.type === "message" && cutEntry.message.role === "user";
	const turnStartIndex = isUserMessage ? -1 : findTurnStartIndex(entries, cutIndex, startIndex);

	return {
		firstKeptEntryIndex: cutIndex,
		turnStartIndex,
		isSplitTurn: !isUserMessage && turnStartIndex !== -1,
	};
}

/**
 * 根据当前分支条目与压缩配置，切分出待总结历史、Split Turn 前半段与 `firstKeptEntryId`。
 * 若没有可压缩的新消息则返回 `undefined`。
 */
export function prepareCompaction(
	branchEntries: SessionEntry[],
	settings: CompactionSettings,
): CompactionPreparation | undefined {
	if (branchEntries.length === 0) {
		return undefined;
	}
	// 如果最后一条已经是 compaction，无需重复压缩。
	const lastEntry = branchEntries[branchEntries.length - 1];
	if (lastEntry?.type === "compaction") {
		return undefined;
	}

	// 定位最近一次 compaction 条目作为本次压缩的边界起点。
	let prevCompactionIndex = -1;
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		if (branchEntries[i]?.type === "compaction") {
			prevCompactionIndex = i;
			break;
		}
	}

	const boundaryStart = prevCompactionIndex + 1;
	const boundaryEnd = branchEntries.length;
	const previousCompaction =
		prevCompactionIndex >= 0 ? branchEntries[prevCompactionIndex] : undefined;
	const previousSummary =
		previousCompaction?.type === "compaction" ? previousCompaction.summary : undefined;

	// 估算压缩前的活跃上下文总 token（前次摘要 + 边界后全部消息）。
	let tokensBefore = previousSummary ? Math.ceil(previousSummary.length / 4) : 0;
	for (let i = boundaryStart; i < boundaryEnd; i++) {
		const entry = branchEntries[i];
		if (entry?.type === "message") {
			tokensBefore += estimateTokens(entry.message);
		}
	}

	const cutPoint = findCutPoint(
		branchEntries,
		boundaryStart,
		boundaryEnd,
		settings.keepRecentTokens ?? DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
	);
	const firstKeptEntry = branchEntries[cutPoint.firstKeptEntryIndex];
	if (!firstKeptEntry) {
		return undefined;
	}

	const historyEnd = cutPoint.isSplitTurn ? cutPoint.turnStartIndex : cutPoint.firstKeptEntryIndex;

	const messagesToSummarize: AgentMessage[] = [];
	for (let i = boundaryStart; i < historyEnd; i++) {
		const entry = branchEntries[i];
		if (entry?.type === "message") {
			messagesToSummarize.push(entry.message);
		}
	}

	const turnPrefixMessages: AgentMessage[] = [];
	if (cutPoint.isSplitTurn && cutPoint.turnStartIndex >= boundaryStart) {
		for (let i = cutPoint.turnStartIndex; i < cutPoint.firstKeptEntryIndex; i++) {
			const entry = branchEntries[i];
			if (entry?.type === "message") {
				turnPrefixMessages.push(entry.message);
			}
		}
	}

	if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0) {
		return undefined;
	}

	return {
		firstKeptEntryId: firstKeptEntry.id,
		messagesToSummarize,
		turnPrefixMessages,
		isSplitTurn: cutPoint.isSplitTurn,
		tokensBefore,
		previousSummary,
	};
}

/** 通过给定 `streamFn` 执行单次无工具摘要请求并校验返回结果。 */
async function completeSummarization(
	model: Model,
	promptText: string,
	streamFn: StreamFn,
	label: string,
	signal?: AbortSignal,
): Promise<string> {
	const context: Context = {
		systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,
		messages: [
			{
				role: "user",
				content: promptText,
				timestamp: Date.now(),
			},
		],
	};
	const stream = await streamFn(model, context, { signal });
	const response = await stream.result();

	const failure = getSummarizationFailure(response, label);
	if (failure) {
		throw new Error(failure);
	}
	if (response.content.some((block) => block.type === "toolCall")) {
		throw new Error(`${label} attempted to call a tool`);
	}
	return contentText(response.content).trim();
}

/**
 * 调用模型总结已完成的历史轮次（支持 `previousSummary` 增量更新与 `customInstructions` 侧重点）。
 */
export async function generateSummary(
	messages: AgentMessage[],
	model: Model,
	streamFn: StreamFn,
	options: {
		customInstructions?: string;
		previousSummary?: string;
		signal?: AbortSignal;
	} = {},
): Promise<string> {
	let basePrompt = options.previousSummary ? UPDATE_SUMMARIZATION_PROMPT : SUMMARIZATION_PROMPT;
	if (options.customInstructions) {
		basePrompt = `${basePrompt}\n\nAdditional focus: ${options.customInstructions}`;
	}

	const conversationText = serializeConversation(messages);
	let promptText = `<conversation>\n${conversationText}\n</conversation>\n\n`;
	if (options.previousSummary) {
		promptText += `<previous-summary>\n${options.previousSummary}\n</previous-summary>\n\n`;
	}
	promptText += basePrompt;

	return completeSummarization(model, promptText, streamFn, "Summarization", options.signal);
}

/**
 * 在 Split Turn 场景下单独总结“当前未完结轮次的前半段”（`TURN_PREFIX_SUMMARIZATION_PROMPT`）。
 */
export async function generateTurnPrefixSummary(
	messages: AgentMessage[],
	model: Model,
	streamFn: StreamFn,
	options: {
		customInstructions?: string;
		signal?: AbortSignal;
	} = {},
): Promise<string> {
	const conversationText = serializeConversation(messages);
	let promptText = `# Conversation\n${conversationText}\n\n# Instructions\n${TURN_PREFIX_SUMMARIZATION_PROMPT}`;
	if (options.customInstructions) {
		promptText += `\n\nAdditional focus: ${options.customInstructions}`;
	}

	return completeSummarization(
		model,
		promptText,
		streamFn,
		"Turn prefix summarization",
		options.signal,
	);
}

/**
 * 执行上下文压缩（与官方 `pi-coding-agent` 保持一致的双请求 Split Turn 策略）：
 * - 常规切点（`!isSplitTurn`）：对 `messagesToSummarize` 发起单次 `generateSummary()`；
 * - 半轮切割（`isSplitTurn && turnPrefixMessages.length > 0`）：
 *   1. 若 `messagesToSummarize.length > 0`，先调用 `generateSummary()` 总结已完成历史，否则沿用 `previousSummary ?? "No prior history."`；
 *   2. 再单独调用 `generateTurnPrefixSummary()` 总结当前轮前半段；
 *   3. 用 `` `${historyText}\n\n---\n\n**Turn Context (split turn):**\n\n${turnPrefixText}` `` 合并成最终摘要。
 */
export async function compact(
	preparation: CompactionPreparation,
	model: Model,
	streamFn: StreamFn,
	customInstructions?: string,
	signal?: AbortSignal,
): Promise<CompactionResult> {
	const {
		firstKeptEntryId,
		messagesToSummarize,
		turnPrefixMessages,
		isSplitTurn,
		tokensBefore,
		previousSummary,
	} = preparation;

	let summary: string;
	if (isSplitTurn && turnPrefixMessages.length > 0) {
		// 半轮切割双请求：先总结已完成历史（若无已完成历史则沿用前次摘要），再单独总结当前轮前半段并拼接。
		let historyText = previousSummary ?? "No prior history.";
		if (messagesToSummarize.length > 0) {
			historyText = await generateSummary(messagesToSummarize, model, streamFn, {
				customInstructions,
				previousSummary,
				signal,
			});
		}
		const turnPrefixText = await generateTurnPrefixSummary(turnPrefixMessages, model, streamFn, {
			customInstructions,
			signal,
		});
		summary = `${historyText}\n\n---\n\n**Turn Context (split turn):**\n\n${turnPrefixText}`;
	} else {
		summary = await generateSummary(messagesToSummarize, model, streamFn, {
			customInstructions,
			previousSummary,
			signal,
		});
	}

	return {
		summary,
		firstKeptEntryId,
		tokensBefore,
	};
}
