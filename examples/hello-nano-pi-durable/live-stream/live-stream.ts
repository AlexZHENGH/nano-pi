import { BACKGROUND_CONTEXT } from "nano-chord/context";
import type { Op } from "nano-chord/delta";
import {
	ConversationTranscript,
	createRegistry,
	Harness,
	LiveDoc,
	type LiveFrame,
	MemoryStorage,
} from "nano-pi-durable";
import { resolveDurableModels, type ScriptedTurn } from "../shared/models.ts";

/** 自包含的代码评审 prompt：贴出一段每次收到分片就直接写盘并推送的反面示例。 */
export const LIVE_STREAM_REVIEW_PROMPT = [
	"请评审下面这段 TypeScript 流式写入代码，指出 3 个主要问题并给出简明改进建议：",
	"```ts",
	'let full = "";',
	"for await (const chunk of modelStream) {",
	"  full += chunk;",
	'  await writeFile("state.json", JSON.stringify({ text: full }));',
	"  broadcastToClients({ text: full });",
	"}",
	"```",
].join("\n");

/** 15.5 实时流式与延迟落盘演示的完整输出摘要。 */
export type LiveStreamDemoResult = {
	readonly liveFrames: number;
	readonly storedPartialCommits: number;
	readonly sampleAppendOps: readonly Op[];
	readonly finalThinking: string;
	readonly finalText: string;
	readonly transcriptSummary: {
		readonly initialCount: number;
		readonly afterLoadEarlierCount: number;
		readonly gapTriggered: boolean;
		readonly filledCount: number;
		readonly totalAfterFill: number;
	};
};

/**
 * 运行 15.5 实时流式与延迟落盘演示：
 * 1. 以缩放窗口 `partialIntervalMs: 25, persistWithinMs: 200` 运行一段带 `[Thinking]` 的长代码评审回复，
 *    对比高频内存推送帧数（`liveFrames`）与合并刷盘次数（`storedPartialCommits`），
 *    并捕获 `nano-chord/delta` 产生的 `["a", ...]` 字符串追加差分；
 * 2. 演示 `ConversationTranscript` 的 `loadEarlier()` 向上翻页与断线 `gap` 补洞。
 */
export async function runLiveStreamDemo(
	options: {
		readonly live?: boolean;
		readonly chunkDelayMs?: number;
		readonly onLiveFrame?: (frame: LiveFrame) => void;
	} = {},
): Promise<LiveStreamDemoResult> {
	const scriptedTurns: ScriptedTurn[] = [
		{
			thinking:
				"逐行看这段循环：每次收到 chunk 都 await writeFile 覆盖整份文件，还会把全量文本广播给所有客户端，且缺少终态刷盘与异常保护。",
			text: "这段代码存在三个明显问题：第一，每次收到分片都同步 await writeFile 会造成严重磁盘写放大并拖慢流式吞吐，建议按 1 秒窗口合并刷盘；第二，每个分片都全量广播给客户端会带来高频冗余传输，建议按 100ms 节流推送增量差分；第三，循环中途异常或结束时缺少统一的 flush 清理，应在 finally 中强制落盘最终状态。",
			chunkDelayMs: options.chunkDelayMs ?? 18,
		},
	];

	const bundle = resolveDurableModels(scriptedTurns, {
		live: options.live,
		defaultChunkDelayMs: options.chunkDelayMs ?? 18,
	});

	const ctx = BACKGROUND_CONTEXT;
	const harness = await Harness.open(
		new MemoryStorage(),
		{
			models: bundle.models,
			registry: createRegistry(),
			// 将生产默认 100ms / 1000ms 等比例缩放为 25ms / 200ms，便于在几百毫秒内观察到多次合并落盘。
			live: { partialIntervalMs: 25, persistWithinMs: 200 },
		},
		ctx,
	);

	const root = await harness.root(
		{
			agent: {
				model: bundle.modelRef,
				systemPrompt: "请用简练的中文给出一段 3 点式的代码架构评审意见。",
			},
		},
		ctx,
	);

	let liveFrames = 0;
	let storedPartialCommits = 0;
	const sampleAppendOps: Op[] = [];
	let finalThinking = "";
	let finalText = "";

	const unwatchLive = harness.watchLive(root.id, (frame) => {
		liveFrames += 1;
		if (frame.state.active) {
			finalThinking = frame.state.thinking;
			finalText = frame.state.text;
		}
		for (const op of frame.ops) {
			if (op[0] === "a" && sampleAppendOps.length < 4) {
				sampleAppendOps.push(op);
			}
		}
		options.onLiveFrame?.(frame);
	});

	const unsubCommits = harness.session.subscribe((pub) => {
		for (const change of pub.changes) {
			if (
				change.kind === "doc" &&
				change.docName === LiveDoc.name &&
				change.scopeKey === root.id &&
				(change.value as { active?: boolean }).active === true
			) {
				storedPartialCommits += 1;
			}
		}
	});

	const sub = await root.submit(
		{ type: "input", content: LIVE_STREAM_REVIEW_PROMPT },
		ctx,
	);
	const settled = await sub.wait(ctx);
	if (settled.status !== "done") {
		throw new Error(`提交未正常完成：${settled.status}`);
	}

	unwatchLive();
	unsubCommits();

	// 第二段：再追加几轮简短记录，演示 ConversationTranscript 的分页与断线 gap 补洞。
	const transcriptStorage = new MemoryStorage();
	const transcriptBundle = resolveDurableModels(
		[
			{ text: "第一轮回复。", chunkDelayMs: 1 },
			{ text: "第二轮回复。", chunkDelayMs: 1 },
			{ text: "第三轮回复。", chunkDelayMs: 1 },
			{ text: "第四轮回复。", chunkDelayMs: 1 },
			{ text: "第五轮回复。", chunkDelayMs: 1 },
		],
		{ defaultChunkDelayMs: 1 },
	);
	const tHarness = await Harness.open(
		transcriptStorage,
		{ models: transcriptBundle.models, registry: createRegistry() },
		ctx,
	);
	const tRoot = await tHarness.root(
		{ agent: { model: transcriptBundle.modelRef } },
		ctx,
	);
	await (await tRoot.submit({ type: "input", content: "第 1 问" }, ctx)).wait(
		ctx,
	);
	await (await tRoot.submit({ type: "input", content: "第 2 问" }, ctx)).wait(
		ctx,
	);
	await (await tRoot.submit({ type: "input", content: "第 3 问" }, ctx)).wait(
		ctx,
	);

	// 此时共有 6 条记录，以 pageSize=2 打开尾部窗口，先向上翻一页，再模拟断线溢出并 fillGap。
	const transcript = await ConversationTranscript.open(
		tHarness.session,
		tRoot.id,
		{ pageSize: 2, maxPauseBuffer: 2 },
		ctx,
	);
	const initialCount = transcript.entries.length;
	await transcript.loadEarlier(ctx);
	const afterLoadEarlierCount = transcript.entries.length;

	transcript.pause();
	await (
		await tRoot.submit({ type: "input", content: "第 4 问（断线期间）" }, ctx)
	).wait(ctx);
	await (
		await tRoot.submit({ type: "input", content: "第 5 问（断线期间）" }, ctx)
	).wait(ctx);
	transcript.resume();
	const gapTriggered = transcript.gap;
	const filledCount = await transcript.fillGap(ctx);
	const totalAfterFill = transcript.entries.length;

	transcript.close();
	await tHarness.close(ctx);
	await harness.close(ctx);

	return {
		liveFrames,
		storedPartialCommits,
		sampleAppendOps,
		finalThinking,
		finalText,
		transcriptSummary: {
			initialCount,
			afterLoadEarlierCount,
			gapTriggered,
			filledCount,
			totalAfterFill,
		},
	};
}
