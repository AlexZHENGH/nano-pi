import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	runOfflineDiagnosticsExercise,
	runSqliteTelemetryDemo,
	seedSampleTelemetryDb,
} from "./sqlite-store.ts";

describe("chord/telemetry-sqlite 持久化遥测与只读查询", () => {
	it("示范流程：createSqliteTelemetry 刷盘后，openTelemetryStore 支持翻页、错误过滤与 10s 指标聚合", async () => {
		const result = await runSqliteTelemetryDemo();

		expect(result.pagedDistinct).toBe(true);
		expect(result.errorTraceCount).toBe(1);
		expect(result.errorTraceRendered).toContain("agent.turn");
		expect(result.errorTraceRendered).toContain("tool.run");
		expect(result.errorTraceRendered).toContain("error Error: 沙箱权限被拒绝");
		expect(result.inputTokensMetric).toEqual({
			count: 2,
			sum: 240,
			min: 120,
			max: 120,
		});
	});

	it.skip("练习验收：runOfflineDiagnosticsExercise 只读翻页、定位错误 Trace 并查询聚合指标", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pi-telemetry-diag-test-"));
		const dbPath = join(dir, "diag.db");
		try {
			await seedSampleTelemetryDb(dbPath);
			const result = await runOfflineDiagnosticsExercise(dbPath);

			expect(result.allTraceIds).toHaveLength(3);
			expect(new Set(result.allTraceIds).size).toBe(3);
			expect(result.errorTraceId).toBeTruthy();
			expect(result.errorRendered).toContain("沙箱权限被拒绝");
			expect(result.shellLatency).toEqual({
				count: 2,
				sum: 120,
				min: 35,
				max: 85,
			});
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
