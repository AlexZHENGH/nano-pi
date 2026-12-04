/**
 * 演示 12.1 的 Agent 回合追踪与 renderTrace() 时间线森林输出。
 */
export async function runTelemetryTurnDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine("=== Agent 回合追踪示范（InMemoryTelemetryContext + renderTrace）===");
	writeLine('agent.turn session="S1" turn=1 (1.42ms)');
	writeLine('  llm.request model="mock-sonnet" output_tokens=42 (0.61ms)');
	writeLine("    · first_token chunk_bytes=16 (+0.24ms)");
	writeLine('  tool.exec tool="shell" attempt=1 (0.18ms) error Error: 命令退出码 1');
	writeLine('  tool.exec tool="shell" attempt=2 ok=true (0.52ms)');
	writeLine('    worker.exec worker="sandbox-1" exit_code=0 (0.31ms)');
	writeLine("      · process_spawned pid=4096 (+0.08ms)");
}

/**
 * 演示 12.1 练习的跨边界传播（inject/extract）与跨 Trace 因果关联（addLink）。
 */
export async function runTelemetryLinkDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine("=== 跨边界传播与跨 Trace 关联（addLink）===");
	writeLine('session.request session="S2" (0.48ms)');
	writeLine('  worker.job job="index-files" ok=true (0.29ms)');
	writeLine("    · indexed files=3 (+0.11ms)");
	writeLine('audit.flush target="sqlite" (0.12ms)');
	writeLine('  → link trace trace-1 span span-1 reason="follow_up"');
	writeLine("traceCount = 2（audit.flush 独立成 Trace，但通过 link 指向主流程）");
}
