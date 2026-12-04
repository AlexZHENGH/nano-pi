import { InMemoryTelemetryContext, telemetryNow } from "nano-pi-telemetry";
import { describe, expect, it } from "vitest";
import { runLinkedBatchDemo, runTurnTraceDemo } from "./spans.ts";

describe("nano-pi-telemetry Span、上下文传播与树形渲染", () => {
	it("基础原语：telemetryNow() 单调微秒时间戳与指标计数骨架正常", () => {
		const t1 = telemetryNow();
		const t2 = telemetryNow();
		expect(t2).toBeGreaterThanOrEqual(t1);

		const memory = new InMemoryTelemetryContext();
		memory.counter("demo.count").add(3, { env: "test" });
		expect(memory.getMetrics()).toHaveLength(1);
		expect(memory.getMetrics()[0].value).toBe(3);
	});

	it.skip("对照验收：复刻 12.1 回合追踪，支持父子 Span、事件、错误标记、跨边界传播与 renderTrace()", async () => {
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

	it.skip("对照验收：inject/extract 延续同一 Trace，addLink() 建立跨 Trace 因果关联与控制字符转义", async () => {
		const result = await runLinkedBatchDemo();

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
