import { describe, expect, it } from "vitest";
import {
	runLiveStreamDemo,
	runTranscriptResumeExercise,
} from "./live-stream.ts";

describe("pi-durable 实时流式输出、延迟落盘与转录本视图", () => {
	it("watch 实时输出多帧 pi.live 思考与正文增量，而 deferred 策略按窗口定期合并落盘", async () => {
		const thinkingDeltas: string[] = [];
		const textDeltas: string[] = [];
		const result = await runLiveStreamDemo({
			// 测试中按比例缩小吐字与落盘窗口，既保持快速执行又能观测到多次定期合并落盘
			fauxOptions: {
				tokensPerSecond: 150,
				tokenSize: { min: 3, max: 5 },
			},
			progress: {
				partialIntervalMs: 15,
				persistWithinMs: 80,
			},
			onThinkingDelta(delta) {
				thinkingDeltas.push(delta);
			},
			onTextDelta(delta) {
				textDeltas.push(delta);
			},
		});

		expect(result.mode).toBe("faux");
		expect(result.liveThinkingPartials.length).toBeGreaterThanOrEqual(2);
		expect(result.livePartials.length).toBeGreaterThanOrEqual(2);
		expect(thinkingDeltas.join("")).toBe(result.finalThinking);
		expect(textDeltas.join("")).toBe(result.finalAnswer);
		// 每一帧流式正文长度应单调递增
		for (let i = 1; i < result.livePartials.length; i += 1) {
			expect(result.livePartials[i].length).toBeGreaterThan(
				result.livePartials[i - 1].length,
			);
		}
		// deferred 既会按 persistWithinMs 定期落盘（> 0，崩溃可保留进度），又显著少于 UI 总帧数（抑制写放大）
		const totalUiFrames =
			result.liveThinkingPartials.length + result.livePartials.length;
		expect(result.storedPartialCommits).toBeGreaterThanOrEqual(1);
		expect(result.storedPartialCommits).toBeLessThan(totalUiFrames);
		expect(result.storedCommits.length).toBeGreaterThan(0);
		expect(
			result.storedCommits.some((commit) =>
				commit.entryKinds.includes("pi.assistant"),
			),
		).toBe(true);
		expect(result.finalAnswer).toContain("夏夜的海风");
	});

	it.skip("小窗口 watch 结合 ConversationTranscript 可完成历史翻页、断线重连与缺口补齐", async () => {
		const result = await runTranscriptResumeExercise();

		expect(result.sawEarlierMarker).toBe(true);
		expect(result.sawGapAfterReconnect).toBe(true);
		expect(result.finalEntryCount).toBe(8);
		expect(result.hasRemainingGapOrEarlier).toBe(false);
	});
});
