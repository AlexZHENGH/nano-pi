import { describe, expect, it } from "vitest";
import {
	runConversationForkExercise,
	runHarnessBasicsDemo,
} from "./harness.ts";

describe("pi-durable Harness 基础与 Fork 分叉", () => {
	it("连续提交两轮输入，watch 收到增量帧且所有条目均持久化落盘", async () => {
		const result = await runHarnessBasicsDemo();

		expect(result.mode).toBe("faux");
		expect(result.answers).toHaveLength(2);
		expect(result.answers[0]).toContain("外滩");
		expect(result.answers[1]).toContain("小笼包");
		expect(result.watchFrameCount).toBeGreaterThan(0);
		// 两轮对话各自包含 1 条 pi.user 与 1 条 pi.assistant，共 4 条条目
		expect(result.entryCount).toBe(4);
		expect(result.docKinds).toEqual(
			expect.arrayContaining(["pi.agent", "pi.live", "pi.usage"]),
		);
	});

	it.skip("在首轮回答处 fork() 分叉后，根对话与分支共享前缀且后续互不干扰", async () => {
		const result = await runConversationForkExercise();

		expect(result.distinctIds).toBe(true);
		expect(result.sharedFirstAnswer.length).toBeGreaterThan(0);
		expect(result.rootSecondAnswer.length).toBeGreaterThan(0);
		expect(result.branchSecondAnswer.length).toBeGreaterThan(0);
		expect(result.rootSecondAnswer).not.toBe(result.branchSecondAnswer);
		expect(result.rootEntryCount).toBe(4);
		expect(result.branchEntryCount).toBe(4);
	});
});
