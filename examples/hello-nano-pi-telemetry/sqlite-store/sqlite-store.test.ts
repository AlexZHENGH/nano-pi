import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isChordError } from "nano-chord";
import { BACKGROUND_CONTEXT, traceIn, withTelemetry } from "nano-chord/context";
import { openNodeSqliteDatabase } from "nano-chord/sqlite/node";
import {
	createSqliteTelemetry,
	ensureTelemetrySchema,
} from "nano-chord/telemetry-sqlite";
import { openTelemetryStore } from "nano-chord/telemetry-sqlite/node";
import { InMemoryTelemetryContext } from "nano-pi-telemetry";
import { describe, expect, it } from "vitest";
import {
	runOfflineDiagnostics,
	runSqliteTelemetryDemo,
	seedSampleTelemetryDb,
} from "./sqlite-store.ts";

describe("nano-chord/telemetry-sqlite 持久化遥测与只读查询", () => {
	it("基础原语：ensureTelemetrySchema 建表与 context withTelemetry/traceIn 联动正常", async () => {
		const db = await openNodeSqliteDatabase(":memory:");
		try {
			ensureTelemetrySchema(db);
			const tables = db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'telemetry_%' ORDER BY name",
				)
				.all()
				.map((row) => row.name);
			expect(tables).toEqual(["telemetry_metrics", "telemetry_spans"]);
		} finally {
			db.close();
		}

		const memory = new InMemoryTelemetryContext();
		await memory.startSpan({ name: "root" }, async (rootSpan) => {
			const ctx = withTelemetry(rootSpan, BACKGROUND_CONTEXT);
			await traceIn(
				{ name: "child", attributes: { via: "chord" } },
				async () => {},
				ctx,
			);
		});
		expect(memory.getSpans().map((s) => s.name)).toEqual(["root", "child"]);
	});

	it.skip("对照验收：复刻 12.3 SQLite 落盘、游标翻页、错误过滤与 10 秒指标桶聚合", async () => {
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

	it.skip("对照验收：复刻 12.3 离线诊断、maxQueuedSpans 背压丢弃计数与 close() 后拒绝查询", async () => {
		const dir = await mkdtemp(join(tmpdir(), "nano-telemetry-diag-test-"));
		const dbPath = join(dir, "diag.db");
		try {
			await seedSampleTelemetryDb(dbPath);
			const result = await runOfflineDiagnostics(dbPath);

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

			// 验证只读句柄 close() 后继续查询会抛出 ChordError("closed")。
			const reader = await openTelemetryStore(dbPath);
			await reader.close();
			await expect(reader.findTraces()).rejects.toSatisfy((err: unknown) =>
				isChordError(err, "closed"),
			);

			// 验证队列上限 maxQueuedSpans 背压丢弃计数。
			const memDb = await openNodeSqliteDatabase(":memory:");
			const limited = await createSqliteTelemetry(memDb, { maxQueuedSpans: 2 });
			try {
				for (let i = 0; i < 4; i++) {
					await limited.startSpan({ name: `op-${i}` }, async () => {});
				}
				expect(limited.droppedSpans).toBe(2);
				await limited.close();
			} finally {
				memDb.close();
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
