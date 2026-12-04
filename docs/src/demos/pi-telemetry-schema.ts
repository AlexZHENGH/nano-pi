/**
 * 演示 12.2 注入 InMemoryTelemetryContext 后的强类型 Span 与 3 类指标输出。
 */
export async function runTelemetrySchemaMemoryDemo(
	writeLine: (line: string) => void,
): Promise<void> {
	writeLine("=== 启用 InMemoryTelemetryContext（类型化 Schema + 3 类指标）===");
	writeLine('业务返回 => { session: "S1", totalTokens: 165, toolOutputs: ["README.md:42 lines"] }');
	writeLine('Spans => ["agent.turn", "tool.run"]（事件 retry attempt=1）');
	writeLine('counter      agent.tokens         +120 (direction="input"), +45 (direction="output")');
	writeLine("upDownCounter agent.inflight_turns +1 → -1（finally 对称归零，净值 = 0）");
	writeLine('histogram    tool.duration_ms     18ms (tool="read_file", context=已绑定 toolSpan)');
}

/**
 * 演示 12.2 注入 NOOP_TELEMETRY_CONTEXT 后的零开销运行对比。
 */
export async function runTelemetrySchemaNoopDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine("=== 注入 NOOP_TELEMETRY_CONTEXT（零开销关闭遥测）===");
	writeLine('业务返回 => { session: "S1", totalTokens: 165, toolOutputs: ["README.md:42 lines"] }');
	writeLine("Spans => 未分配任何内存对象（空操作透传回调）");
	writeLine("Metrics => NOOP_TELEMETRY_METRICS 空操作，无任何记录开销");
}
