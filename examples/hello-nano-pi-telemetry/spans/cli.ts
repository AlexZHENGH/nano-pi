import { runTurnTraceDemo } from "./spans.ts";

try {
	const result = await runTurnTraceDemo();
	console.log("=== nano-pi-telemetry Span 与树形渲染对照 ===");
	console.log("traceId:", result.traceId);
	console.log("spanNames:", JSON.stringify(result.spanNames));
	console.log("errorSpanCount:", result.errorSpanCount);
	console.log("carrierKeys:", JSON.stringify(result.carrierKeys));
	console.log("\n--- renderTrace() 输出 ---");
	console.log(result.rendered);
} catch (error) {
	console.log(
		"尚未完成实现：",
		error instanceof Error ? error.message : String(error),
	);
	console.log(
		"请先补全 packages/nano-pi-telemetry/src/memory.ts 与 render.ts 中的 TODO。",
	);
}
