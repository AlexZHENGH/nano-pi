import { runTurnTraceDemo } from "./spans.ts";

const result = await runTurnTraceDemo();
console.log("=== @earendil-works/pi-telemetry Span 与树形渲染示范 ===");
console.log("traceId:", result.traceId);
console.log("spanNames:", JSON.stringify(result.spanNames));
console.log("errorSpanCount:", result.errorSpanCount);
console.log("carrierKeys:", JSON.stringify(result.carrierKeys));
console.log("\n--- renderTrace() 输出 ---");
console.log(result.rendered);
