import { describe, expect, it } from "vitest";
import {
	runSingleCheckTask,
	runTaskGraphTelemetry,
	TASK_GRAPH_GREETING_PROMPT,
} from "./task-graph.ts";

describe("pi-durable 持久化任务图与内置遥测", () => {
	it("单个 CheckItemTask 完成后产出结果，且遥测记录 pi.durable.phase Span", async () => {
		const { result, spanNames } = await runSingleCheckTask("天气");

		expect(result.item).toBe("天气");
		expect(result.status).toBe("ready");
		expect(spanNames).toContain("pi.durable.phase");
	});

	it.skip("父任务派生 3 个并行子任务并挂起等待汇总，全程输出任务图与 content-free 遥测树", async () => {
		const result = await runTaskGraphTelemetry();

		expect(result.mode).toBe("faux");
		expect(result.checklistResult.total).toBe(3);
		expect(result.checklistResult.readyCount).toBe(3);
		expect(result.checklistResult.notes).toHaveLength(3);
		expect(result.sawParentWaiting).toBe(true);
		expect(result.maxLiveNodes).toBeGreaterThanOrEqual(4);
		expect(result.spanNames).toEqual(
			expect.arrayContaining(["pi.durable.submit", "pi.durable.phase"]),
		);
		expect(result.metricNames).toContain("pi.durable.phase.duration");
		expect(result.renderedTraces.length).toBeGreaterThan(0);
		// content-free 原则：遥测 Trace 中绝不泄露用户原始提问正文
		for (const tree of result.renderedTraces) {
			expect(tree).not.toContain(TASK_GRAPH_GREETING_PROMPT);
		}
	});
});
