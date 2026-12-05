import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
	type RegisterFauxProviderOptions,
} from "@earendil-works/pi-ai/providers/faux";
import {
	AssistantEntry,
	type CommitChange,
	ConversationTranscript,
	createRegistry,
	type EntryRecord,
	Harness,
	type LiveState,
	MemoryStorage,
} from "@earendil-works/pi-durable";
import {
	createDurableModels,
	extractAssistantText,
	extractAssistantThinking,
	extractLiveGenerationText,
	extractLiveGenerationThinking,
} from "../shared/models.ts";

/** `runLiveStreamDemo` 默认发送给模型的用户提示词。 */
export const LIVE_STREAM_DEMO_PROMPT = "用三句话描写夏夜海边的风、浪声和星空。";

/** 将较长文本截断为紧凑摘要，便于落盘日志展示。 */
function truncateText(text: string, maxChars = 16): string {
	const singleLine = text.replace(/\s+/g, " ").trim();
	if (singleLine.length <= maxChars) return singleLine;
	return `${singleLine.slice(0, maxChars)}…`;
}

/** 从任意转录本条目（`pi.user` / `pi.assistant`）提取用于日志摘要的纯文本。 */
function extractEntryPreview(entry: EntryRecord): string {
	const first = entry.model?.[0];
	if (!first) return "";
	if (first.role === "user") {
		if (typeof first.content === "string") return first.content;
		return first.content
			.filter(
				(block): block is { type: "text"; text: string } =>
					block.type === "text",
			)
			.map((block) => block.text)
			.join("");
	}
	if (first.role === "assistant") {
		return extractAssistantText(entry);
	}
	return "";
}

/** 将 `CommitPublication` 中的单条变更格式化为可读摘要。 */
function formatCommitChange(change: CommitChange): string {
	switch (change.type) {
		case "entry": {
			const preview = truncateText(extractEntryPreview(change.value));
			return preview
				? `entry(${change.value.kind}:"${preview}")`
				: `entry(${change.value.kind})`;
		}
		case "submission":
			return `submission(${change.value.status})`;
		case "task": {
			const state = change.value.state;
			if (state.status === "terminal") {
				return `task(${change.value.kind}:terminal/${state.outcome.status})`;
			}
			const checkpoint =
				"checkpoint" in state &&
				state.checkpoint &&
				typeof state.checkpoint === "object" &&
				"phase" in state.checkpoint &&
				typeof state.checkpoint.phase === "string"
					? `/${state.checkpoint.phase}`
					: "";
			return `task(${change.value.kind}:${state.status}${checkpoint})`;
		}
		case "conversation":
			return `conversation(#${change.value.id})`;
		case "document":
			return change.kind === "retire"
				? `doc(${change.record.kind}:retire)`
				: `doc(${change.record.kind})`;
		case "document.copy":
			return `doc(${change.record.kind}:copy)`;
	}
}

/** 单笔已真正写入 Storage 的提交摘要。 */
export type StoredCommitSummary = {
	readonly seq: number;
	/** 该笔提交是否包含非空的 `pi.live.generation.message` 流式中间快照。 */
	readonly hasLivePartial: boolean;
	/** 该笔提交包含的全部变更摘要（条目、提交凭证、任务状态、文档）。 */
	readonly changes: readonly string[];
	/** 该笔提交落盘的条目类型列表（如 `pi.user`、`pi.assistant`）。 */
	readonly entryKinds: readonly string[];
	/** 该笔提交落盘的文档类型列表（如 `pi.live`、`pi.usage`）。 */
	readonly docKinds: readonly string[];
};

/** 运行流式进度示范或转录本练习时的可选参数。 */
export type LiveStreamOptions = {
	/** 为 true 时改用真实 OpenAI 兼容模型；默认 false 走离线流式 Faux。 */
	readonly live?: boolean;
	/** 可选的离线流式速率覆盖（例如测试中加快吐字速度，CLI 保持自然阅读节奏）。 */
	readonly fauxOptions?: RegisterFauxProviderOptions;
	/** 可选的流式节流与延迟落盘窗口配置；默认 `partialIntervalMs: 25, persistWithinMs: 250`（按比例缩小自生产默认的 100ms / 1000ms）。 */
	readonly progress?: {
		readonly partialIntervalMs?: number;
		readonly persistWithinMs?: number;
	};
	/** 每当 `watch()` 收到新的思考块增量时立刻触发，便于终端或 UI 当场渲染 `[Thinking]`。 */
	readonly onThinkingDelta?: (
		delta: string,
		partialThinking: string,
		frameIndex: number,
	) => void;
	/** 每当 `watch()` 收到新的正文文本增量时立刻触发，便于终端或 UI 当场渲染 `[Assistant]`。 */
	readonly onTextDelta?: (
		delta: string,
		partialText: string,
		frameIndex: number,
	) => void;
	/** 每当一笔提交真正写入 Storage 时触发，便于对照观察延迟落盘。 */
	readonly onStoredCommit?: (commit: StoredCommitSummary) => void;
};

/** `runLiveStreamDemo` 返回的流式观测与延迟落盘对比结果。 */
export type LiveStreamDemoResult = {
	readonly mode: "faux" | "live";
	/** `watch()` 在生成过程中观察到的递增思考快照（无思考块时为空数组）。 */
	readonly liveThinkingPartials: readonly string[];
	/** `watch()` 在生成过程中观察到的按时间递增的 `pi.live.generation.message` 正文快照。 */
	readonly livePartials: readonly string[];
	/** 底层 Storage 实际落盘的包含 `pi.live.generation.message` 的提交次数。 */
	readonly storedPartialCommits: number;
	/** 整轮提交期间底层 Storage 实际落盘的提交摘要列表。 */
	readonly storedCommits: readonly StoredCommitSummary[];
	/** 最终原子落盘到 `pi.assistant` 条目中的思考内容（若模型返回）。 */
	readonly finalThinking: string;
	/** 最终原子落盘到 `pi.assistant` 条目中的完整正文。 */
	readonly finalAnswer: string;
};

/**
 * 示范：通过 `root.watch()` 实时消费 `pi.live.generation.message` 的流式增量并当场回调输出，
 * 同时通过 `harness.observeCommits()` 对比 UI 实时帧数与底层 Storage 实际落盘次数，
 * 直观验证 `settings.progress` 与 `deferred` 延迟落盘机制。
 */
export async function runLiveStreamDemo(
	options: LiveStreamOptions = {},
): Promise<LiveStreamDemoResult> {
	const ctx = BACKGROUND_CONTEXT;
	const { models, modelRef, mode } = createDurableModels({
		live: options.live,
		// 离线默认按自然打字节奏吐出思考与正文；测试可通过 fauxOptions 提速
		fauxOptions: options.fauxOptions ?? {
			tokensPerSecond: 35,
			tokenSize: { min: 2, max: 4 },
		},
		responses: [
			fauxAssistantMessage([
				fauxThinking(
					"先选夏夜海边三个具象画面：微咸的海风、拍岸的浪声和倒映在水面的银河，各用一句收束。",
				),
				fauxText(
					"夏夜的海风带着淡淡的咸味，轻轻拂过温热的沙滩。远处的海浪一阵阵拍打礁石，像低沉而规律的催眠曲。抬头望去，银河斜挂在深蓝色的夜空里，星光洒在起伏的海面上微微闪烁。",
				),
			]),
		],
	});

	const storage = new MemoryStorage();
	const registry = createRegistry();

	// partialIntervalMs 控制向 pi.live 节流写入的最小间隔（生产默认 100ms）；
	// persistWithinMs 控制内存中的 deferred 进度最晚多久合并刷盘一次（生产默认 1000ms），
	// 既抑制高频写盘，又保证崩溃最多只丢失一个窗口内的流式进度
	const partialIntervalMs = options.progress?.partialIntervalMs ?? 25;
	const persistWithinMs = options.progress?.persistWithinMs ?? 250;
	const harness = await Harness.open(
		storage,
		{
			models,
			registry,
			settings: {
				progress: {
					partialIntervalMs,
					persistWithinMs,
				},
			},
		},
		ctx,
	);

	try {
		const root = await harness.root(ctx, { agent: { model: modelRef } });

		// 1. 挂载 observeCommits()：仅在变更真正写入 Storage 后触发，记录每笔落盘明细
		const storedCommits: StoredCommitSummary[] = [];
		let storedPartialCommits = 0;
		const commitObs = harness.observeCommits({
			advance(publication) {
				const changes: string[] = [];
				const entryKinds: string[] = [];
				const docKinds: string[] = [];
				let hasLivePartial = false;

				for (const change of publication.changes) {
					changes.push(formatCommitChange(change));
					if (change.type === "entry") {
						entryKinds.push(change.value.kind);
					} else if (change.type === "document" && change.kind === "change") {
						docKinds.push(change.record.kind);
						if (change.record.kind === "pi.live") {
							const liveDoc = change.value as LiveState;
							if (
								extractLiveGenerationThinking(liveDoc).length > 0 ||
								extractLiveGenerationText(liveDoc).length > 0
							) {
								hasLivePartial = true;
							}
						}
					}
				}

				if (hasLivePartial) {
					storedPartialCommits += 1;
				}
				const summary: StoredCommitSummary = {
					seq: publication.seq,
					hasLivePartial,
					changes,
					entryKinds,
					docKinds,
				};
				storedCommits.push(summary);
				options.onStoredCommit?.(summary);
			},
			end() {},
		});

		// 2. 挂载 root.watch()：内存采纳即推送，分别追踪 thinking 与 text 增量游标并立刻回调
		const watch = await root.watch(ctx);
		const liveThinkingPartials: string[] = [];
		const livePartials: string[] = [];
		let emittedThinkingLength = 0;
		let emittedLength = 0;

		watch.start(async (call) => {
			if (call.kind !== "value") return;
			const liveDoc = call.value.docs["pi.live"] as LiveState | undefined;

			const partialThinking = extractLiveGenerationThinking(liveDoc);
			if (partialThinking.length > emittedThinkingLength) {
				const delta = partialThinking.slice(emittedThinkingLength);
				emittedThinkingLength = partialThinking.length;
				liveThinkingPartials.push(partialThinking);
				options.onThinkingDelta?.(
					delta,
					partialThinking,
					liveThinkingPartials.length,
				);
			}

			const partialText = extractLiveGenerationText(liveDoc);
			if (partialText.length > emittedLength) {
				const delta = partialText.slice(emittedLength);
				emittedLength = partialText.length;
				livePartials.push(partialText);
				options.onTextDelta?.(delta, partialText, livePartials.length);
			}
		});

		const submission = await root.submit(
			{
				type: "input",
				content: LIVE_STREAM_DEMO_PROMPT,
			},
			ctx,
		);
		const settled = await submission.wait(ctx);
		if (settled.status !== "done" || settled.type !== "input") {
			throw new Error(`提交未正常回答，状态：${settled.status}`);
		}

		await harness.waitForIdle(ctx);
		await watch.stop();
		commitObs.detach();

		const assistantEntry = await root.commit(
			(tx) => tx.entry(AssistantEntry, settled.answer),
			ctx,
		);
		const finalThinking = extractAssistantThinking(assistantEntry);
		const finalAnswer = extractAssistantText(assistantEntry);

		// 补吐最后一小段尚未落入节流窗口的尾字，确保屏幕与最终落盘内容完全一致
		if (finalThinking.length > emittedThinkingLength) {
			const tailThinking = finalThinking.slice(emittedThinkingLength);
			emittedThinkingLength = finalThinking.length;
			options.onThinkingDelta?.(
				tailThinking,
				finalThinking,
				liveThinkingPartials.length + 1,
			);
		}
		if (finalAnswer.length > emittedLength) {
			const tailDelta = finalAnswer.slice(emittedLength);
			emittedLength = finalAnswer.length;
			options.onTextDelta?.(tailDelta, finalAnswer, livePartials.length + 1);
		}

		return {
			mode,
			liveThinkingPartials,
			livePartials,
			storedPartialCommits,
			storedCommits,
			finalThinking,
			finalAnswer,
		};
	} finally {
		await harness.close(ctx);
	}
}

/** 练习 `runTranscriptResumeExercise` 的验收结果。 */
export type TranscriptResumeResult = {
	/** 首次用小窗口挂载 watch 后，`ConversationTranscript.merge()` 是否给出了 `earlier` 占位项。 */
	readonly sawEarlierMarker: boolean;
	/** 断线期间产生超出窗口上限的新条目后，使用 `transcript.resume` 重连是否检测到 `gap` 缺口项。 */
	readonly sawGapAfterReconnect: boolean;
	/** 调用 `loadEarlier()` 与 `fillGap()` 补全后，客户端持有的总条目数（4 轮共 8 条）。 */
	readonly finalEntryCount: number;
	/** 补全完成后，`items` 中是否已不再残留 `earlier` 或 `gap` 占位项。 */
	readonly hasRemainingGapOrEarlier: boolean;
};

/**
 * 练习：使用 `ConversationTranscript` 承接小窗口 `watch()` 流，
 * 依次完成历史翻页（`loadEarlier()`）、模拟断线重连（`transcript.resume`）与缺口补齐（`fillGap()`）。
 */
export async function runTranscriptResumeExercise(
	options: LiveStreamOptions = {},
): Promise<TranscriptResumeResult> {
	const ctx = BACKGROUND_CONTEXT;

	// 1. 准备 4 轮脚本化回复并打开 Harness
	const { models, modelRef } = createDurableModels({
		live: options.live,
		responses: [
			fauxAssistantMessage("水星。"),
			fauxAssistantMessage("金星。"),
			fauxAssistantMessage("火星。"),
			fauxAssistantMessage("木星。"),
		],
	});

	const storage = new MemoryStorage();
	const registry = createRegistry();
	const harness = await Harness.open(storage, { models, registry }, ctx);

	try {
		const root = await harness.root(ctx, { agent: { model: modelRef } });

		// 辅助函数：提交一轮输入并等待其结算完成
		const submitTurn = async (content: string) => {
			const sub = await root.submit({ type: "input", content }, ctx);
			const settled = await sub.wait(ctx);
			if (settled.status !== "done") {
				throw new Error(`提交未完成，状态：${settled.status}`);
			}
		};

		// 2. 先完成前 2 轮（共 4 条条目：2 条 user + 2 条 assistant）
		await submitTurn("只用两个字说出一个太阳系行星的名称。");
		await submitTurn("只用两个字说出另一个太阳系行星的名称。");

		// 3. 创建客户端 ConversationTranscript，并挂载仅含最新 2 条的小窗口 watch1
		const transcript = new ConversationTranscript(
			(query, limit, c) => root.entries(query, limit, undefined, c),
			{ pageSize: 2 },
		);
		const watch1 = await root.watch(ctx, { min: 2, max: 3 });
		let view = transcript.merge(watch1.value);
		const sawEarlierMarker = view.items.some((item) => item.kind === "earlier");

		// 4. 向上翻页补齐更早历史，然后停止 watch1 模拟客户端断线
		while (view.items.some((item) => item.kind === "earlier")) {
			view = await transcript.loadEarlier(ctx);
		}
		await watch1.stop();

		// 5. 断线期间服务端继续推进第 3、4 轮（新增 4 条条目，超过小窗口 max: 3）
		await submitTurn("只用两个字说出第三个太阳系行星的名称。");
		await submitTurn("只用两个字说出第四个太阳系行星的名称。");

		// 6. 使用 transcript.resume 配合同样的小窗口重连，检测并补齐 gap 缺口
		const watch2 = await root.watch(ctx, {
			...transcript.resume,
			min: 2,
			max: 3,
		});
		view = transcript.merge(watch2.value);
		const sawGapAfterReconnect = view.items.some((item) => item.kind === "gap");

		while (true) {
			const gap = view.items.find((item) => item.kind === "gap");
			if (!gap) break;
			view = await transcript.fillGap(gap, ctx);
		}
		await watch2.stop();

		const finalEntryCount = view.items.filter(
			(item) => item.kind === "entry",
		).length;
		const hasRemainingGapOrEarlier = view.items.some(
			(item) => item.kind === "gap" || item.kind === "earlier",
		);

		return {
			sawEarlierMarker,
			sawGapAfterReconnect,
			finalEntryCount,
			hasRemainingGapOrEarlier,
		};
	} finally {
		await harness.close(ctx);
	}
}
