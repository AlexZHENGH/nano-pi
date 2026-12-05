import { runTypedTelemetryDemo } from "./schema-metrics.ts";

try {
	const result = await runTypedTelemetryDemo();
	console.log("=== nano-pi-telemetry 类型化 Schema 与指标对照 ===");
	console.log("InMemory 业务结果:", JSON.stringify(result.memoryResult));
	console.log("NOOP 业务结果:", JSON.stringify(result.noopResult));
	console.log("记录的 Span:", JSON.stringify(result.spanNames));
	console.log("指标测量条数:", result.measurementCount);
	console.log("inflight_turns 净值:", result.inflightNet);
	console.log("histogram 关联上下文:", result.histogramHasContext);
	console.log(
		"histogram 透传元数据:",
		result.histogramUnit,
		JSON.stringify(result.histogramBoundaries),
	);
} catch (error) {
	console.log(
		"尚未完成实现：",
		error instanceof Error ? error.message : String(error),
	);
	console.log(
		"请先补全 packages/nano-pi-telemetry/src/noop.ts 与 schema.ts 中的 TODO。",
	);
}
