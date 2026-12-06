import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import {
	CompactionEntry,
	createRegistry,
	Harness,
	MemoryStorage,
} from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import {
	createCustomCompactionExtension,
	runCompactionDemo,
	runOverflowRecoveryDemo,
} from "./compaction.ts";

describe("14.6 pi-durable 上下文压缩与溢出恢复", () => {
	it("跨过后台阈值自动非阻塞压缩，且忙碌期手动 compact() 在回合边界落盘", async () => {
		const result = await runCompactionDemo();
		expect(result.mode).toBe("faux");
		expect(result.backgroundCompacted).toBe(true);
		expect(result.manualStatusBeforeAnswer).toBe("queued");
		expect(result.manualStatusAfterAnswer).toBe("done");
		// 压缩只收缩模型可见上下文，底层持久化条目始终完整保留。
		expect(result.finalStoredEntries).toBeGreaterThan(
			result.finalContextMessages,
		);
	});

	it("上下文溢出时自动触发 overflow 压缩并重试完成回答", async () => {
		const result = await runOverflowRecoveryDemo();
		expect(result.answerStatus).toBe("done");
		expect(result.headReason).toBe("overflow");
		expect(result.summaryCount).toBeGreaterThanOrEqual(1);
		expect(result.storedEntries).toBeGreaterThan(result.contextMessages);
	});

	it("beforeCompact 扩展钩子可以接管摘要生成并写入自定义摘要", async () => {
		const context = BACKGROUND_CONTEXT;
		const faux = fauxProvider({
			models: [{ id: "tiny-hook", contextWindow: 3000, maxTokens: 1000 }],
		});
		faux.setResponses([
			fauxAssistantMessage("第一轮详细回复：已记录全部机票与酒店候选方案。"),
			fauxAssistantMessage("第二轮详细回复：已确认鼓浪屿船票时间与退改规则。"),
		]);
		const models = createModels();
		models.setProvider(faux.provider);

		const customSummary =
			"## 自定义摘要\n已由业务扩展直接生成，未消耗摘要模型调用。";
		const registry = createRegistry();
		registry.install(createCustomCompactionExtension(customSummary));
		const harness = await Harness.open(
			new MemoryStorage(),
			{
				models,
				registry,
				settings: { compaction: { enabled: false, keepRecentTokens: 10 } },
			},
			context,
		);

		try {
			const root = await harness.root(context, {
				agent: {
					model: { provider: "faux", modelId: "tiny-hook" },
				},
			});

			const first = await root.submit(
				{ type: "input", content: "帮我整理机票和酒店" },
				context,
			);
			await first.wait(context);
			const second = await root.submit(
				{ type: "input", content: "再核对一下船票时间" },
				context,
			);
			await second.wait(context);

			const taskId = await root.compact("用扩展生成摘要", context);
			const { state } = await harness.waitForTask(taskId, context);
			expect(state.outcome.status).toBe("completed");
			const placementId =
				state.outcome.status === "completed"
					? state.outcome.result.submissionId
					: undefined;
			expect(placementId).toBeDefined();
			if (placementId === undefined) {
				throw new Error("未返回压缩落盘提交 ID");
			}
			const placement = await harness.submission(placementId, context);
			if (!placement) {
				throw new Error("未找到压缩落盘提交句柄");
			}
			const settled = await placement.wait(context);
			expect(settled.status).toBe("done");

			const view = await root.context(context);
			expect(CompactionEntry.is(view.head)).toBe(true);
			const summaryMsg = view.messages.find((msg) => msg.role === "user");
			const summaryText =
				summaryMsg === undefined
					? ""
					: typeof summaryMsg.content === "string"
						? summaryMsg.content
						: summaryMsg.content
								.filter(
									(b): b is { type: "text"; text: string } => b.type === "text",
								)
								.map((b) => b.text)
								.join("");
			expect(summaryText).toContain("已由业务扩展直接生成");
		} finally {
			await harness.close(context);
		}
	});
});
