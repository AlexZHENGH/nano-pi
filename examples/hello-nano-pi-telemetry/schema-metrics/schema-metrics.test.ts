import {
	createTypedSpanStarter,
	defineTelemetrySchema,
	InMemoryTelemetryContext,
	NOOP_TELEMETRY_CONTEXT,
} from "nano-pi-telemetry";
import { describe, expect, it } from "vitest";
import {
	AgentTelemetrySchema,
	type BatchWorkItem,
	runToolBatchMetrics,
	runTypedTelemetryDemo,
} from "./schema-metrics.ts";

describe("nano-pi-telemetry 类型化 Schema、指标与 NOOP", () => {
	it("基础原语：defineTelemetrySchema 保留字面量类型，编译期精确拒绝非法属性与重名 Schema", () => {
		expect(AgentTelemetrySchema.version).toBe(1);
		expect(AgentTelemetrySchema.metrics["tool.duration_ms"].boundaries).toEqual(
			[10, 50, 200],
		);

		// 编译期负向断言：仅参与 tsc 类型检查，运行时不执行。
		const typeCheckOnly = (telemetry: InMemoryTelemetryContext) => {
			const startSpan = createTypedSpanStarter(telemetry, [
				AgentTelemetrySchema,
			]);
			void startSpan(
				// @ts-expect-error mode 枚举不允许未声明的值
				"agent.turn",
				{ session: "S1", mode: "unknown" },
				() => {},
			);
			void startSpan(
				// @ts-expect-error 禁止传入 Schema 未声明的多余属性
				"agent.turn",
				{ session: "S1", mode: "headless", extra: 1 },
				() => {},
			);

			const dupSchema = defineTelemetrySchema({
				version: 1,
				spans: {
					"agent.turn": {
						description: "重名 Span",
						parents: { kind: "any" },
						startAttributes: {},
						endAttributes: {},
						status: { default: "ok", errorWhen: "err" },
					},
				},
			});
			// @ts-expect-error 多 Schema 中存在重名 Span 时应在编译期报错
			void createTypedSpanStarter(telemetry, [AgentTelemetrySchema, dupSchema]);
		};
		expect(typeCheckOnly).toBeTypeOf("function");
	});

	it.skip("对照验收：复刻 12.2 Agent 回合强类型 Span、三类指标元数据透传与 NOOP 零开销兼容", async () => {
		const result = await runTypedTelemetryDemo();

		expect(result.memoryResult.totalTokens).toBe(165);
		expect(result.noopResult.totalTokens).toBe(165);
		expect(result.spanNames).toEqual(["agent.turn", "tool.run"]);
		expect(result.measurementCount).toBe(5);
		expect(result.inflightNet).toBe(0);
		expect(result.histogramHasContext).toBe(true);
		expect(result.histogramUnit).toBe("ms");
		expect(result.histogramBoundaries).toEqual([10, 50, 200]);
	});

	it.skip("对照验收：复刻 12.2 BatchTelemetrySchema 批处理埋点与 NOOP 双模式验收", async () => {
		const items: BatchWorkItem[] = [
			{ id: "i1", kind: "file", latencyMs: 12, bytes: 128 },
			{ id: "i2", kind: "shell", latencyMs: 45, bytes: 256 },
		];

		const memory = new InMemoryTelemetryContext();
		const summary = await runToolBatchMetrics(items, memory);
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

		const noopSummary = await runToolBatchMetrics(
			items,
			NOOP_TELEMETRY_CONTEXT,
		);
		expect(noopSummary).toEqual({ processed: 2, totalBytes: 384 });
	});
});
