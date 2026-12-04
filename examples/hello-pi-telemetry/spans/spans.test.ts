import { describe, expect, it } from "vitest";
import { runLinkedBatchExercise, runTurnTraceDemo } from "./spans.ts";

describe("pi-telemetry Span、上下文传播与树形渲染", () => {
	it("示范流程：记录父子 Span、事件、错误状态与跨边界传播，并用 renderTrace() 渲染森林", async () => {
		const result = await runTurnTraceDemo();

		expect(result.traceId).toBeTruthy();
		expect(result.spanNames).toEqual([
			"agent.turn",
			"llm.request",
			"tool.exec",
			"tool.exec",
			"worker.exec",
		]);
		expect(result.errorSpanCount).toBe(1);
		expect(result.carrierKeys.length).toBeGreaterThanOrEqual(1);
		expect(result.rendered).toContain("agent.turn");
		expect(result.rendered).toContain("· first_token");
		expect(result.rendered).toContain("error Error: 命令退出码 1");
		expect(result.rendered).toContain("    worker.exec");
	});

	it.skip("练习验收：inject/extract 延续同一 Trace，addLink() 建立跨 Trace 因果关联", async () => {
		const result = await runLinkedBatchExercise();

		expect(result.traceCount).toBe(2);
		expect(result.linkedSpanName).toBe("audit.flush");
		expect(result.linkTargetTraceId).toBe(result.mainTraceId);
		expect(result.rendered).toContain("session.request");
		expect(result.rendered).toContain("  worker.job");
		expect(result.rendered).toContain("· indexed");
		expect(result.rendered).toContain("→ link trace");
		expect(result.rendered).toContain('reason="follow_up"');
	});
});
