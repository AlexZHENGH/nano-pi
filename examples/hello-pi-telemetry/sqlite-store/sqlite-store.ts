import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BACKGROUND_CONTEXT,
	traceIn,
	withTelemetry,
} from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { createSqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import { openTelemetryStore } from "@earendil-works/chord/telemetry-sqlite/node";
import { renderTrace } from "@earendil-works/pi-telemetry/render";
import { runTypedAgentTurn } from "../schema-metrics/schema-metrics.ts";

// ============================================================================
// 示范部分：createSqliteTelemetry 缓冲落盘 + withTelemetry/traceIn + openTelemetryStore 只读查询
// ============================================================================

/** `runSqliteTelemetryDemo()` 的结构化运行结果。 */
export type SqliteTelemetryDemoResult = {
	/** 通过 `cursor` 翻页查出的第 1 页与第 2 页 Trace ID 是否互不相同。 */
	pagedDistinct: boolean;
	/** 按 `errors: true` 过滤命中的错误 Trace 数量。 */
	errorTraceCount: number;
	/** 错误 Trace 经 `renderTrace()` 渲染后的文本。 */
	errorTraceRendered: string;
	/** `agent.tokens` 指标（`direction="input"`）在 10 秒时间桶内的聚合统计。 */
	inputTokensMetric: {
		readonly count: number;
		readonly sum: number;
		readonly min: number;
		readonly max: number;
	};
};

/**
 * 在指定 SQLite 路径上写入 3 条遥测 Trace（2 条正常回合 + 1 条含错误 Span 的回合）并刷盘关闭。
 */
export async function seedSampleTelemetryDb(dbPath: string): Promise<void> {
	const db = await openNodeSqliteDatabase(dbPath);
	const telemetry = await createSqliteTelemetry(db);
	try {
		// 1. 写入 2 条正常回合（复用 12.2 的强类型埋点函数）。
		await runTypedAgentTurn("S1", "interactive", telemetry);
		await runTypedAgentTurn("S2", "headless", telemetry);

		// 2. 写入 1 条带错误的回合，并演示通过 `withTelemetry()` + `traceIn()` 衔接 Chord Context。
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
		} catch {
			// 异常已被 `traceIn` 自动记录到 Span 状态中。
		}
	} finally {
		// `close()` 会把已结束的 Span 以及尚未满 10 秒的当前指标时间桶一并刷盘落库。
		await telemetry.close();
		await db.close();
	}
}

/**
 * 示范：写入 SQLite 遥测库后，以 `openTelemetryStore()` 只读模式执行翻页、错误过滤与指标查询。
 */
export async function runSqliteTelemetryDemo(): Promise<SqliteTelemetryDemoResult> {
	const dir = await mkdtemp(join(tmpdir(), "pi-telemetry-sqlite-demo-"));
	const dbPath = join(dir, "telemetry.db");

	try {
		await seedSampleTelemetryDb(dbPath);

		const reader = await openTelemetryStore(dbPath);
		try {
			// 1. 按时间倒序分页查询（每页 1 条，通过不透明 `cursor` 翻出第 2 页）。
			const page1 = await reader.findTraces({ limit: 1 });
			const page2 = await reader.findTraces({ limit: 1, cursor: page1.cursor });
			const pagedDistinct =
				page1.traces.length === 1 &&
				page2.traces.length === 1 &&
				page1.traces[0].traceId !== page2.traces[0].traceId;

			// 2. 按 `errors: true` 精准筛选包含错误 Span 的 Trace，并用 `getTrace()` + `renderTrace()` 渲染。
			const errorResult = await reader.findTraces({ errors: true });
			const firstErrorTrace = errorResult.traces[0]
				? await reader.getTrace(errorResult.traces[0].traceId)
				: undefined;
			const errorTraceRendered = firstErrorTrace
				? renderTrace(firstErrorTrace.spans)
				: "";

			// 3. 查询 10 秒时间桶聚合后的 `agent.tokens`（direction="input"）指标行。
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

// ============================================================================
// 练习部分：只读离线诊断查询（cursor 全量翻页 + 错误定位 + 指标聚合）
// ============================================================================

/** `runOfflineDiagnosticsExercise()` 的结构化诊断结果。 */
export type OfflineDiagnosticsResult = {
	/** 通过 `limit: 1` 逐页翻出的全部 Trace ID 列表。 */
	allTraceIds: string[];
	/** 错误 Trace 的 ID。 */
	errorTraceId: string;
	/** 错误 Trace 经 `renderTrace()` 渲染的诊断树。 */
	errorRendered: string;
	/** `tool.duration_ms`（`tool="shell"`）的聚合统计。 */
	shellLatency: {
		readonly count: number;
		readonly sum: number;
		readonly min: number;
		readonly max: number;
	};
};

/**
 * 练习：使用 `openTelemetryStore(dbPath)` 以只读模式打开遥测库并完成离线诊断。
 *
 * 行为要求：
 * 1. 用 `openTelemetryStore(dbPath)` 打开只读遥测库，并在 `try/finally` 中确保调用 `reader.close()`；
 * 2. 循环调用 `reader.findTraces({ limit: 1, cursor })` 直到不再返回 `cursor`，收集全部 `traceId` 到 `allTraceIds`；
 * 3. 调用 `reader.findTraces({ errors: true })` 找到首条错误 Trace，再用 `reader.getTrace(traceId)` 与
 *    `renderTrace(trace.spans)` 生成 `errorRendered`；
 * 4. 调用 `reader.findMetrics({ name: "tool.duration_ms", attributes: { tool: "shell" } })`，
 *    提取首行聚合统计的 `count`、`sum`、`min`、`max` 并返回。
 */
export async function runOfflineDiagnosticsExercise(
	dbPath: string,
): Promise<OfflineDiagnosticsResult> {
	const reader = await openTelemetryStore(dbPath);
	try {
		// 1. 借助不透明 cursor 以 limit: 1 逐页拉取全部 Trace ID。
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

		// 2. 筛选含错误的 Trace，再用 `getTrace()` + `renderTrace()` 渲染完整诊断树。
		const errorPage = await reader.findTraces({ errors: true });
		const errorTraceId = errorPage.traces[0]?.traceId ?? "";
		const errorTrace = errorTraceId
			? await reader.getTrace(errorTraceId)
			: undefined;
		const errorRendered = errorTrace ? renderTrace(errorTrace.spans) : "";

		// 3. 查询 `tool.duration_ms`（tool="shell"）的 10 秒时间桶聚合统计。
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
