import {
	AssistantEntry,
	buildCompactedView,
	CompactionEntry,
	createRegistry,
	type EntryRecord,
	estimateActiveContextTokens,
	Harness,
	isCompactionPlacementStale,
	MemoryStorage,
	ResetEntry,
	selectCompactionCut,
	ToolResultEntry,
	UserEntry,
} from "nano-pi-durable";
import { describe, expect, it } from "vitest";
import {
	createCompactionTestModels,
	createCustomSummaryExtension,
	runNanoCompactionDemo,
} from "./compaction.ts";

/** 构造测试用条目记录的辅助函数。 */
function makeEntry(
	id: string,
	commit: number,
	type: string,
	data: EntryRecord["data"],
): EntryRecord {
	return { id, conversationId: "root", commit, type, data };
}

describe("15.7 nano-pi-durable 持久化上下文压缩", () => {
	it("buildCompactedView 按最新 CompactionEntry.firstKeptEntryId 截断视图且保留底层条目", () => {
		const entries: EntryRecord[] = [
			makeEntry("e1", 1, UserEntry.type, { content: "早期问题 1" }),
			makeEntry("e2", 2, AssistantEntry.type, { content: "早期回答 1" }),
			makeEntry("e3", 3, UserEntry.type, { content: "近期问题 2" }),
			makeEntry("e4", 4, AssistantEntry.type, { content: "近期回答 2" }),
			makeEntry("e5", 5, CompactionEntry.type, {
				summary: "已总结早期对话",
				firstKeptEntryId: "e3",
				reason: "manual",
				summarizedCount: 2,
			}),
		];

		const view = buildCompactedView(entries);
		expect(view.head?.id).toBe("e5");
		expect(view.keptEntries.map((e) => e.id)).toEqual(["e3", "e4"]);
		expect(estimateActiveContextTokens(entries)).toBeGreaterThan(0);
	});

	it.skip("selectCompactionCut 正确选择切点且不撕裂 toolCall 与 toolResult 配对", () => {
		const entries: EntryRecord[] = [
			makeEntry("e1", 1, UserEntry.type, {
				content: "早期需求说明 ".repeat(20),
			}),
			makeEntry("e2", 2, AssistantEntry.type, {
				content: "早期设计回复 ".repeat(20),
			}),
			makeEntry("e3", 3, UserEntry.type, { content: "请读取配置文件" }),
			makeEntry("e4", 4, AssistantEntry.type, {
				content: "",
				toolCalls: [
					{ id: "call-1", name: "read", arguments: { path: "app.json" } },
				],
				stopReason: "toolUse",
			}),
			makeEntry("e5", 5, ToolResultEntry.type, {
				toolCallId: "call-1",
				toolName: "read",
				content: '{"port":3000}',
				isError: false,
			}),
			makeEntry("e6", 6, AssistantEntry.type, { content: "端口为 3000。" }),
		];

		// 保留尾部约 25 token，刚好落在 e5 (ToolResultEntry) 附近，必须向前保护 e4 (AssistantEntry)。
		const cut = selectCompactionCut(entries, 25);
		expect(cut).toBeDefined();
		expect(cut?.firstKeptEntryId).toBe("e4");
		expect(cut?.entriesToSummarize.map((e) => e.id)).toEqual([
			"e1",
			"e2",
			"e3",
		]);
		expect(cut?.tailEntryId).toBe("e6");
	});

	it.skip("isCompactionPlacementStale 在发生 reset 或更靠后的压缩落盘时判定为 stale", () => {
		const base: EntryRecord[] = [
			makeEntry("e1", 1, UserEntry.type, { content: "q1" }),
			makeEntry("e2", 2, AssistantEntry.type, { content: "a1" }),
			makeEntry("e3", 3, UserEntry.type, { content: "q2" }),
			makeEntry("e4", 4, AssistantEntry.type, { content: "a2" }),
		];

		// 仅有正常新对话追加，未发生 reset 或更靠后的压缩 -> 不算过时。
		const withNewTurn: EntryRecord[] = [
			...base,
			makeEntry("e5", 5, UserEntry.type, { content: "q3" }),
		];
		expect(isCompactionPlacementStale(withNewTurn, "e4", "e3")).toBe(false);

		// 期间发生了 ResetEntry -> 判定过时。
		const withReset: EntryRecord[] = [
			...base,
			makeEntry("e5", 5, ResetEntry.type, { handoff: "开启新主题" }),
		];
		expect(isCompactionPlacementStale(withReset, "e4", "e3")).toBe(true);

		// 期间已有切点更靠后（firstKeptEntryId: "e4"）的压缩先落盘 -> 判定过时。
		const withNewerCompaction: EntryRecord[] = [
			...base,
			makeEntry("e5", 5, CompactionEntry.type, {
				summary: "更新的摘要",
				firstKeptEntryId: "e4",
				reason: "manual",
				summarizedCount: 3,
			}),
		];
		expect(isCompactionPlacementStale(withNewerCompaction, "e4", "e3")).toBe(
			true,
		);
	});

	it.skip("端到端跑通后台阈值压缩、手动 compact() 与上下文溢出自动重试", async () => {
		const result = await runNanoCompactionDemo();
		expect(result.mode).toBe("scripted");
		expect(result.backgroundCompacted).toBe(true);
		expect(result.manualOutput.status).toBe("placed");
		expect(result.overflowAnswerStatus).toBe("done");
		expect(result.overflowHeadReason).toBe("overflow");
		expect(result.finalStoredEntries).toBeGreaterThan(
			result.finalContextMessages,
		);
	});

	it.skip("beforeCompact 扩展钩子可以接管摘要生成并跳过摘要模型调用", async () => {
		let summaryModelCalls = 0;
		const { models, modelRef } = createCompactionTestModels({
			onCall: (context) => {
				if (context.systemPrompt?.includes("summarization")) {
					summaryModelCalls += 1;
				}
				return { text: "普通回复内容 ".repeat(20) };
			},
		});

		const registry = createRegistry();
		registry.install(
			createCustomSummaryExtension(
				"## 业务自定义摘要\n由 beforeCompact 钩子直接生成。",
			),
		);
		const harness = await Harness.open(new MemoryStorage(), {
			models,
			registry,
			compaction: {
				enabled: false,
				contextWindow: 3000,
				reserveTokens: 500,
				keepRecentTokens: 15,
				backgroundTokens: 0,
			},
		});

		try {
			const root = await harness.root({ agent: { model: modelRef } });
			await (
				await root.submit({ type: "input", content: "第一轮需求说明" })
			).wait();
			await (
				await root.submit({ type: "input", content: "第二轮补充约束" })
			).wait();

			const taskId = await root.compact("保留全部约束");
			const record = await harness.waitForTask(taskId);
			expect(record.status).toBe("completed");
			expect(summaryModelCalls).toBe(0);

			const ctx = await root.context();
			expect(ctx.head?.data.summary).toContain("业务自定义摘要");
		} finally {
			await harness.close();
		}
	});
});
