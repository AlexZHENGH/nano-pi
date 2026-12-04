import { runTypedTelemetryDemo } from "./schema-metrics.ts";

const result = await runTypedTelemetryDemo();
console.log("=== @earendil-works/pi-telemetry 类型化 Schema 与指标示范 ===");
console.log("InMemory 业务结果:", JSON.stringify(result.memoryResult));
console.log("NOOP 业务结果:", JSON.stringify(result.noopResult));
console.log("记录的 Span:", JSON.stringify(result.spanNames));
console.log("指标测量条数:", result.measurementCount);
console.log("inflight_turns 净值（应归零）:", result.inflightNet);
console.log("histogram 关联 Span 上下文:", result.histogramHasContext);
