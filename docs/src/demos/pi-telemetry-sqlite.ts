/**
 * 演示 12.3 的 SQLite 遥测缓冲写入与 close() 刷盘。
 */
export async function runTelemetrySqliteWriteDemo(
	writeLine: (line: string) => void,
): Promise<void> {
	writeLine("=== SQLite 遥测缓冲写入与刷盘（createSqliteTelemetry）===");
	writeLine('写入 Trace #1: agent.turn (session="S1", input_tokens=120)');
	writeLine('写入 Trace #2: agent.turn (session="S2", input_tokens=120)');
	writeLine("写入 Trace #3: agent.turn → traceIn(tool.run) error Error: 沙箱权限被拒绝");
	writeLine("await telemetry.close() => 批量事务落盘全部 Span + 未满 10s 指标时间桶");
}

/**
 * 演示 12.3 的只读离线诊断查询（openTelemetryStore + findTraces + findMetrics）。
 */
export async function runTelemetrySqliteQueryDemo(
	writeLine: (line: string) => void,
): Promise<void> {
	writeLine("=== 只读离线诊断查询（openTelemetryStore）===");
	writeLine("findTraces({ limit: 1 }) + cursor 翻页 => 3 条独立 Trace");
	writeLine("findTraces({ errors: true }) => 命中 1 条错误 Trace:");
	writeLine('  agent.turn session="S3" mode="headless" (0.42ms) error Error: 沙箱权限被拒绝');
	writeLine('    tool.run tool="shell" (0.19ms) error Error: 沙箱权限被拒绝');
	writeLine('findMetrics({ name: "agent.tokens", attributes: { direction: "input" } })');
	writeLine("  => { count: 2, sum: 240, min: 120, max: 120 }");
}
