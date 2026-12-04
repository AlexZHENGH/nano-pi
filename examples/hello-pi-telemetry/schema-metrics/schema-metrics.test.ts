import {
	InMemoryTelemetryContext,
	NOOP_TELEMETRY_CONTEXT,
} from "@earendil-works/pi-telemetry";
import { describe, expect, it } from "vitest";
import {
	type BatchWorkItem,
	runToolBatchMetricsExercise,
	runTypedTelemetryDemo,
} from "./schema-metrics.ts";

describe("pi-telemetry 类型化 Schema 与指标", () => {
	it("示范流程：强类型 Span 与 counter/upDownCounter/histogram 记录完整，且 NOOP 零开销兼容", async () => {
		const result = await runTypedTelemetryDemo();

		expect(result.memoryResult.totalTokens).toBe(165);
		expect(result.noopResult.totalTokens).toBe(165);
		expect(result.spanNames).toEqual(["agent.turn", "tool.run"]);
		expect(result.measurementCount).toBe(5);
		expect(result.inflightNet).toBe(0);
		expect(result.histogramHasContext).toBe(true);
	});

	it.skip("练习验收：runToolBatchMetricsExercise 正确记录批处理 Span、3 类指标与 NOOP 兼容", async () => {
		const items: BatchWorkItem[] = [
			{ id: "i1", kind: "file", latencyMs: 12, bytes: 128 },
			{ id: "i2", kind: "shell", latencyMs: 45, bytes: 256 },
		];

		// 1. InMemory 模式：验证 Span 嵌套、3 类指标数值、active 净值归零及 histogram 上下文绑定。
		const memory = new InMemoryTelemetryContext();
		const summary = await runToolBatchMetricsExercise(items, memory);
		expect(summary).toEqual({ processed: 2, totalBytes: 384 });

		const spans = memory.getSpans();
		expect(spans.map((s) => s.name)).toEqual([
			"batch.run",
			"batch.item",
			"batch.item",
		]);
		expect(spans[0].attributes.succeeded).toBe(2);

		const measurements = memory.getMetrics();
		const activeNet = measurements
			.filter((m) => m.name === "batch.active")
			.reduce((sum, m) => sum + m.value, 0);
		const itemCount = measurements
			.filter((m) => m.name === "batch.items")
			.reduce((sum, m) => sum + m.value, 0);
		const latencies = measurements.filter((m) => m.name === "batch.latency_ms");

		expect(activeNet).toBe(0);
		expect(itemCount).toBe(2);
		expect(latencies).toHaveLength(2);
		expect(latencies.every((m) => m.context !== null)).toBe(true);

		// 2. NOOP 模式：关闭遥测后业务返回值完全一致且不抛错。
		const noopSummary = await runToolBatchMetricsExercise(
			items,
			NOOP_TELEMETRY_CONTEXT,
		);
		expect(noopSummary).toEqual({ processed: 2, totalBytes: 384 });
	});
});
