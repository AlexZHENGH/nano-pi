import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, traceIn, withTelemetry } from "nano-chord/context";
import { openNodeSqliteDatabase } from "nano-chord/sqlite/node";
import { createSqliteTelemetry } from "nano-chord/telemetry-sqlite";
import { openTelemetryStore } from "nano-chord/telemetry-sqlite/node";
import { renderTrace } from "nano-pi-telemetry/render";
import { runTypedAgentTurn } from "../schema-metrics/schema-metrics.ts";

// ============================================================================
// 对照示例：复刻 12.3 的 SQLite 遥测落盘与只读离线诊断场景
// ============================================================================

export type SqliteTelemetryDemoResult = {
	pagedDistinct: boolean;
	errorTraceCount: number;
	errorTraceRendered: string;
	inputTokensMetric: {
		readonly count: number;
		readonly sum: number;
		readonly min: number;
		readonly max: number;
	};
};

/** 在指定 SQLite 路径上写入 3 条遥测 Trace（含 `withTelemetry` + `traceIn`）并刷盘关闭。 */
export async function seedSampleTelemetryDb(dbPath: string): Promise<void> {
	const db = await openNodeSqliteDatabase(dbPath);
	const telemetry = await createSqliteTelemetry(db);
	try {
		await runTypedAgentTurn("S1", "interactive", telemetry);
		await runTypedAgentTurn("S2", "headless", telemetry);

		const durationHistogram = telemetry.metrics.histogram("tool.duration_ms", {
			unit: "ms",
		});
		try {
			await telemetry.startSpan(
				{ name: "agent.turn", attributes: { session: "S3", mode: "headless" } },
				async (turnSpan) => {
					const chordCtx = withTelemetry(turnSpan, BACKGROUND_CONTEXT);
					await traceIn(
						{ name: "tool.run", attributes: { tool: "shell" } },
						async (toolCtx) => {
							durationHistogram.record(
								35,
								{ tool: "shell" },
								toolCtx.telemetry,
							);
							durationHistogram.record(
								85,
								{ tool: "shell" },
								toolCtx.telemetry,
							);
							throw new Error("沙箱权限被拒绝");
						},
						chordCtx,
					);
				},
			);
		} catch {}
	} finally {
		await telemetry.close();
		db.close();
	}
}

/** 复刻 `12.3` 的 SQLite 遥测写入与只读查询示范。 */
export async function runSqliteTelemetryDemo(): Promise<SqliteTelemetryDemoResult> {
	const dir = await mkdtemp(join(tmpdir(), "nano-telemetry-sqlite-demo-"));
	const dbPath = join(dir, "telemetry.db");

	try {
		await seedSampleTelemetryDb(dbPath);

		const reader = await openTelemetryStore(dbPath);
		try {
			const page1 = await reader.findTraces({ limit: 1 });
			const page2 = await reader.findTraces({ limit: 1, cursor: page1.cursor });
			const pagedDistinct =
				page1.traces.length === 1 &&
				page2.traces.length === 1 &&
				page1.traces[0].traceId !== page2.traces[0].traceId;

			const errorResult = await reader.findTraces({ errors: true });
			const firstErrorTrace = errorResult.traces[0]
				? await reader.getTrace(errorResult.traces[0].traceId)
				: undefined;
			const errorTraceRendered = firstErrorTrace
				? renderTrace(firstErrorTrace.spans)
				: "";

			const tokenRows = await reader.findMetrics({
				name: "agent.tokens",
				attributes: { direction: "input" },
			});
			const row = tokenRows[0];

			return {
				pagedDistinct,
				errorTraceCount: errorResult.traces.length,
				errorTraceRendered,
				inputTokensMetric: {
					count: row?.count ?? 0,
					sum: row?.sum ?? 0,
					min: row?.min ?? 0,
					max: row?.max ?? 0,
				},
			};
		} finally {
			await reader.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

export type OfflineDiagnosticsResult = {
	allTraceIds: string[];
	errorTraceId: string;
	errorRendered: string;
	shellLatency: {
		readonly count: number;
		readonly sum: number;
		readonly min: number;
		readonly max: number;
	};
};

/** 复刻 `12.3` 的只读离线诊断查询。 */
export async function runOfflineDiagnostics(
	dbPath: string,
): Promise<OfflineDiagnosticsResult> {
	const reader = await openTelemetryStore(dbPath);
	try {
		const allTraceIds: string[] = [];
		let cursor: string | undefined;
		do {
			const page = await reader.findTraces(
				cursor === undefined ? { limit: 1 } : { limit: 1, cursor },
			);
			for (const trace of page.traces) {
				allTraceIds.push(trace.traceId);
			}
			cursor = page.cursor;
		} while (cursor !== undefined);

		const errorPage = await reader.findTraces({ errors: true });
		const errorTraceId = errorPage.traces[0]?.traceId ?? "";
		const errorTrace = errorTraceId
			? await reader.getTrace(errorTraceId)
			: undefined;
		const errorRendered = errorTrace ? renderTrace(errorTrace.spans) : "";

		const metricRows = await reader.findMetrics({
			name: "tool.duration_ms",
			attributes: { tool: "shell" },
		});
		const row = metricRows[0];

		return {
			allTraceIds,
			errorTraceId,
			errorRendered,
			shellLatency: {
				count: row?.count ?? 0,
				sum: row?.sum ?? 0,
				min: row?.min ?? 0,
				max: row?.max ?? 0,
			},
		};
	} finally {
		await reader.close();
	}
}
