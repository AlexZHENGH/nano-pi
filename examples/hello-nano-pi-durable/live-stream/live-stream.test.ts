import { expect, it } from "vitest";
import { runLiveStreamDemo } from "./live-stream.ts";

it.skip("双窗口合并器实现高频内存流式推送与定期合并落盘（0 < storedPartialCommits < liveFrames）", async () => {
	const result = await runLiveStreamDemo({ chunkDelayMs: 18 });

	expect(result.finalThinking.length).toBeGreaterThan(0);
	expect(result.finalText).toContain("合并刷盘");
	expect(result.storedPartialCommits).toBeGreaterThan(0);
	expect(result.liveFrames).toBeGreaterThan(result.storedPartialCommits);
	expect(result.sampleAppendOps.some((op) => op[0] === "a")).toBe(true);
});

it.skip("ConversationTranscript 支持向上翻页、断线溢出标记 gap 与 fillGap 无损补洞", async () => {
	const result = await runLiveStreamDemo({ chunkDelayMs: 8 });
	const t = result.transcriptSummary;

	expect(t.initialCount).toBe(2);
	expect(t.afterLoadEarlierCount).toBe(4);
	expect(t.gapTriggered).toBe(true);
	expect(t.filledCount).toBe(4);
	// 初始 2 条 + 向上翻页 2 条 + 断线期间新增 4 条 = 8 条（按 commit 去重对齐，保留已翻页历史）。
	expect(t.totalAfterFill).toBe(8);
});
