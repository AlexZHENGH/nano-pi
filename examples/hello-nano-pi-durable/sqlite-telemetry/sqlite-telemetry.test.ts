import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runSqliteTelemetryDemo } from "./sqlite-telemetry.ts";

it.skip("SQLite 存储支持崩溃重开恢复、只读检视与跨重启 requestId 幂等", async () => {
	const dir = await mkdtemp(join(tmpdir(), "nano-pi-durable-sqlite-test-"));
	try {
		const result = await runSqliteTelemetryDemo({
			dbPath: join(dir, "session.sqlite"),
		});

		expect(result.inspectCommitBeforeResume).toBeGreaterThan(0);
		expect(result.inspectPendingTasks).toBeGreaterThan(0);
		expect(result.readOnlyRejectedWrite).toBe(true);
		expect(result.requestIdReusedAfterRestart).toBe(true);
		expect(result.resumedAnswer).toContain("0.2.0");
		expect(result.versionDiff).toContain(
			'- export const APP_VERSION = "0.1.0";',
		);
		expect(result.versionDiff).toContain(
			'+ export const APP_VERSION = "0.2.0";',
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it.skip("Harness 遥测埋点完整覆盖 generation/tool 并严格保持 content-free", async () => {
	const dir = await mkdtemp(join(tmpdir(), "nano-pi-durable-telemetry-test-"));
	try {
		const result = await runSqliteTelemetryDemo({
			dbPath: join(dir, "session.sqlite"),
		});

		expect(result.spanNames).toContain("durable.generation");
		expect(result.spanNames).toContain("durable.tool");
		expect(result.traceText).toContain("durable.generation");
		expect(result.traceText).toContain("durable.tool");

		// 严格断言 content-free：用户 prompt 与模型回复正文绝不进入 Span 属性。
		expect(result.spanAttributesJson).not.toContain("升级到 0.2.0");
		expect(result.spanAttributesJson).not.toContain("APP_VERSION");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
