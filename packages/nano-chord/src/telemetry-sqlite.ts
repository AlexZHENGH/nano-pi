import { randomUUID } from "node:crypto";
import {
	type HistogramOptions,
	type InstrumentOptions,
	type MetricQuery,
	type SpanAttributes,
	type SpanLink,
	type SpanOptions,
	type SpanStatus,
	type StoredMetric,
	type StoredSpan,
	type StoredTrace,
	type TelemetryCarrier,
	type TelemetryContext,
	type TelemetryCounter,
	type TelemetryHistogram,
	type TelemetryMetrics,
	type TelemetryPropagation,
	type TelemetrySpan,
	type TelemetryStore,
	type TelemetryUpDownCounter,
	type TraceQuery,
	telemetryNow,
} from "nano-pi-telemetry";
import type { SqliteDatabase } from "./sqlite-node.ts";
import { runSqliteTransaction } from "./store.ts";

/** 10 秒指标聚合时间桶宽度（毫秒）。 */
export const METRIC_INTERVAL_MS = 10_000;

/** 默认保留时长：7 天（毫秒）。 */
const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** 默认内存待刷盘 Span 上限。 */
const DEFAULT_MAX_QUEUED_SPANS = 10_000;

/** `createSqliteTelemetry()` 可选配置。 */
export type SqliteTelemetryOptions = {
	/** 历史数据保留时长（毫秒），默认 7 天；每次刷盘事务内顺带清理过期记录。 */
	readonly retentionMs?: number;
	/** 内存待刷盘 Span 队列上限，默认 10,000；超出后丢弃并累计 `droppedSpans`。 */
	readonly maxQueuedSpans?: number;
};

/** SQLite 遥测记录器与查询器联合接口。 */
export type SqliteTelemetry = TelemetryContext &
	TelemetryStore & {
		readonly metrics: TelemetryMetrics;
		readonly propagation: TelemetryPropagation;
		readonly droppedSpans: number;
		readonly droppedMeasurements: number;
		/** 将已结束的 Span 与已走完的 10 秒指标时间桶批量写入 SQLite。 */
		flush(): Promise<void>;
		/** 停止记录并将剩余 Span 及未满 10 秒的当前指标时间桶一并刷盘（不关闭 `db`）。 */
		close(): Promise<void>;
	};

/** 内存中的单个 10 秒指标聚合桶。 */
export type PendingMetricBucket = {
	readonly intervalMs: number;
	readonly name: string;
	readonly kind: "counter" | "upDownCounter" | "histogram";
	readonly unit?: string;
	readonly attributesJson: string;
	readonly attributes: SpanAttributes;
	count: number;
	sum: number;
	min: number;
	max: number;
};

type SpanIdentity = {
	readonly traceId: string;
	readonly spanId: string;
};

const CARRIER_TRACE = "nano-trace";
const CARRIER_SPAN = "nano-span";

/** 过滤 `undefined` 属性并按键名排序序列化为规范 JSON，用于指标维度去重键。 */
export function canonicalAttributesJson(attributes?: SpanAttributes): {
	readonly cleaned: SpanAttributes;
	readonly json: string;
} {
	const cleaned: SpanAttributes = {};
	if (attributes) {
		for (const key of Object.keys(attributes).sort()) {
			const value = attributes[key];
			if (value !== undefined) {
				cleaned[key] = Array.isArray(value) ? [...value] : value;
			}
		}
	}
	return { cleaned, json: JSON.stringify(cleaned) };
}

/** 初始化 SQLite 遥测物理表与索引（幂等 DDL）。 */
export function ensureTelemetrySchema(db: SqliteDatabase): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS telemetry_spans (
			id TEXT PRIMARY KEY,
			trace_id TEXT NOT NULL,
			parent_id TEXT,
			name TEXT NOT NULL,
			started_ms REAL NOT NULL,
			ended_ms REAL NOT NULL,
			status_json TEXT NOT NULL,
			is_error INTEGER NOT NULL,
			attributes_json TEXT NOT NULL,
			events_json TEXT NOT NULL,
			links_json TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_telemetry_spans_trace_start
			ON telemetry_spans (trace_id, started_ms);
		CREATE INDEX IF NOT EXISTS idx_telemetry_spans_start
			ON telemetry_spans (started_ms);
		CREATE TABLE IF NOT EXISTS telemetry_metrics (
			interval_ms INTEGER NOT NULL,
			name TEXT NOT NULL,
			kind TEXT NOT NULL,
			unit TEXT,
			attributes_json TEXT NOT NULL,
			count INTEGER NOT NULL,
			sum REAL NOT NULL,
			min REAL NOT NULL,
			max REAL NOT NULL,
			PRIMARY KEY (interval_ms, name, kind, attributes_json)
		);
		CREATE INDEX IF NOT EXISTS idx_telemetry_metrics_name_interval
			ON telemetry_metrics (name, interval_ms);
	`);
}

/**
 * 将一次指标测量合入内存中的 10 秒时间桶（`buckets` Map）。
 *
 * 行为要求：
 * 1. 计算 `intervalMs = Math.floor(nowMs / METRIC_INTERVAL_MS) * METRIC_INTERVAL_MS`；
 * 2. 用 `canonicalAttributesJson(attributes)` 规范化维度属性，以 `${intervalMs}|${kind}|${name}|${json}` 为桶键；
 * 3. 若桶已存在，原地累加 `count += 1`、`sum += value`、`min = Math.min(min, value)`、`max = Math.max(max, value)`；
 * 4. 若桶不存在：若 `buckets.size >= maxBuckets` 返回 `false`（表示背压丢弃）；否则创建新桶并返回 `true`。
 */
export function recordMetricBucket(
	buckets: Map<string, PendingMetricBucket>,
	input: {
		readonly kind: "counter" | "upDownCounter" | "histogram";
		readonly name: string;
		readonly unit?: string;
		readonly value: number;
		readonly attributes?: SpanAttributes;
		readonly nowMs: number;
		readonly maxBuckets: number;
	},
): boolean {
	const intervalMs = Math.floor(input.nowMs / METRIC_INTERVAL_MS) * METRIC_INTERVAL_MS;
	const { cleaned, json } = canonicalAttributesJson(input.attributes);
	const key = `${intervalMs}|${input.kind}|${input.name}|${json}`;

	const existing = buckets.get(key);
	if (existing) {
		existing.count += 1;
		existing.sum += input.value;
		existing.min = Math.min(existing.min, input.value);
		existing.max = Math.max(existing.max, input.value);
		return true;
	}

	if (buckets.size >= input.maxBuckets) return false;
	buckets.set(key, {
		intervalMs,
		name: input.name,
		kind: input.kind,
		unit: input.unit,
		attributesJson: json,
		attributes: cleaned,
		count: 1,
		sum: input.value,
		min: input.value,
		max: input.value,
	});
	return true;
}

/**
 * 在单一 SQLite 事务中批量落盘待刷盘 Span 与满足条件的 10 秒指标桶，并清理过期历史数据。
 *
 * 行为要求：
 * 1. 取出所有 `pendingSpans`（清空数组）；
 * 2. 筛选需要刷盘的指标桶：若 `includePartialIntervals === true` 刷出全部桶；
 *    否则只刷出 `bucket.intervalMs + METRIC_INTERVAL_MS <= nowMs`（已走完 10 秒）的桶，并从 `buckets` 中删除；
 * 3. 若两者皆为空则直接返回；
 * 4. 在 `runSqliteTransaction(db, ...)` 中：
 *    - 用 `INSERT OR IGNORE INTO telemetry_spans` 写入全部 Span；
 *    - 用 `INSERT INTO telemetry_metrics ... ON CONFLICT(...) DO UPDATE SET count = count + excluded.count, sum = sum + excluded.sum, min = MIN(min, excluded.min), max = MAX(max, excluded.max)` 合并指标桶；
 *    - 删除 `started_ms < nowMs - retentionMs` 的旧 Span 与 `interval_ms < nowMs - retentionMs` 的旧指标。
 */
export function flushBuffers(
	db: SqliteDatabase,
	pendingSpans: StoredSpan[],
	buckets: Map<string, PendingMetricBucket>,
	options: {
		readonly nowMs: number;
		readonly retentionMs: number;
		readonly includePartialIntervals: boolean;
	},
): void {
	const spansToWrite = pendingSpans.splice(0, pendingSpans.length);
	const bucketsToWrite: PendingMetricBucket[] = [];
	for (const [key, bucket] of buckets) {
		if (
			options.includePartialIntervals ||
			bucket.intervalMs + METRIC_INTERVAL_MS <= options.nowMs
		) {
			bucketsToWrite.push(bucket);
			buckets.delete(key);
		}
	}

	if (spansToWrite.length === 0 && bucketsToWrite.length === 0) return;

	const cutoffMs = options.nowMs - options.retentionMs;
	runSqliteTransaction(db, () => {
		const insertSpan = db.prepare(`
			INSERT OR IGNORE INTO telemetry_spans
				(id, trace_id, parent_id, name, started_ms, ended_ms, status_json, is_error, attributes_json, events_json, links_json)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`);
		for (const span of spansToWrite) {
			insertSpan.run(
				span.id,
				span.traceId,
				span.parentId ?? null,
				span.name,
				span.startedMs,
				span.endedMs,
				JSON.stringify(span.status),
				span.status.status === "error" ? 1 : 0,
				JSON.stringify(span.attributes),
				JSON.stringify(span.events),
				JSON.stringify(span.links),
			);
		}

		const upsertMetric = db.prepare(`
			INSERT INTO telemetry_metrics
				(interval_ms, name, kind, unit, attributes_json, count, sum, min, max)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (interval_ms, name, kind, attributes_json) DO UPDATE SET
				count = count + excluded.count,
				sum = sum + excluded.sum,
				min = MIN(min, excluded.min),
				max = MAX(max, excluded.max)
		`);
		for (const bucket of bucketsToWrite) {
			upsertMetric.run(
				bucket.intervalMs,
				bucket.name,
				bucket.kind,
				bucket.unit ?? null,
				bucket.attributesJson,
				bucket.count,
				bucket.sum,
				bucket.min,
				bucket.max,
			);
		}

		db.prepare("DELETE FROM telemetry_spans WHERE started_ms < ?").run(cutoffMs);
		db.prepare("DELETE FROM telemetry_metrics WHERE interval_ms < ?").run(cutoffMs);
	});
}

/** 将 SQLite 查出的 `telemetry_spans` 行反序列化为 `StoredSpan`。 */
function rowToStoredSpan(row: Record<string, unknown>): StoredSpan {
	const parentId =
		row.parent_id === null || row.parent_id === undefined ? undefined : String(row.parent_id);
	return {
		id: String(row.id),
		traceId: String(row.trace_id),
		...(parentId !== undefined ? { parentId } : {}),
		name: String(row.name),
		startedMs: Number(row.started_ms),
		endedMs: Number(row.ended_ms),
		status: JSON.parse(String(row.status_json)) as SpanStatus,
		attributes: JSON.parse(String(row.attributes_json)) as SpanAttributes,
		events: JSON.parse(String(row.events_json)) as StoredSpan["events"],
		links: JSON.parse(String(row.links_json)) as StoredSpan["links"],
	};
}

/** 按 `traceId` 从 SQLite 查询单条完整 Trace；不存在时返回 `undefined`。 */
export function querySqliteTrace(db: SqliteDatabase, traceId: string): StoredTrace | undefined {
	const rows = db
		.prepare("SELECT * FROM telemetry_spans WHERE trace_id = ? ORDER BY started_ms ASC, id ASC")
		.all(traceId);
	if (rows.length === 0) return undefined;
	return {
		traceId,
		spans: rows.map(rowToStoredSpan),
	};
}

/**
 * 从 SQLite 过滤并分页查询 Trace（按最早 Span 倒序排列，支持不透明 `cursor`）。
 *
 * 行为要求：
 * 1. 从 `telemetry_spans` 读出所有行按 `trace_id` 组装为 `StoredTrace[]`（每条 Trace 内按 `started_ms ASC, id ASC` 排序）；
 * 2. 按 `query?.name`、`query?.errors`、`query?.attributes`、`query?.startMin`、`query?.startMax` 过滤；
 * 3. 按每条 Trace 最早 Span 的 `startedMs` 降序排列，解码 Base64URL `cursor` 偏移量，
 *    切片返回 `limit`（默认 20）条及下一页不透明 `cursor`。
 */
export function querySqliteTraces(
	db: SqliteDatabase,
	query?: TraceQuery,
): { readonly traces: readonly StoredTrace[]; readonly cursor?: string } {
	const rows = db.prepare("SELECT * FROM telemetry_spans ORDER BY started_ms ASC, id ASC").all();
	const grouped = new Map<string, StoredSpan[]>();
	for (const row of rows) {
		const span = rowToStoredSpan(row);
		const list = grouped.get(span.traceId);
		if (list) list.push(span);
		else grouped.set(span.traceId, [span]);
	}

	const traces: StoredTrace[] = [];
	for (const [traceId, spans] of grouped) {
		const earliest = spans[0];
		if (query?.name !== undefined && earliest.name !== query.name) continue;
		if (query?.errors === true && !spans.some((s) => s.status.status === "error")) continue;
		if (query?.startMin !== undefined && earliest.startedMs < query.startMin) continue;
		if (query?.startMax !== undefined && earliest.startedMs > query.startMax) continue;
		if (query?.attributes) {
			const entries = Object.entries(query.attributes);
			const matched = spans.some((s) => entries.every(([k, v]) => s.attributes[k] === v));
			if (!matched) continue;
		}
		traces.push({ traceId, spans });
	}

	traces.sort(
		(a, b) => b.spans[0].startedMs - a.spans[0].startedMs || b.traceId.localeCompare(a.traceId),
	);

	const offset = query?.cursor
		? Number(Buffer.from(query.cursor, "base64url").toString("utf8"))
		: 0;
	const limit = query?.limit ?? 20;
	const sliced = traces.slice(offset, offset + limit);
	const nextOffset = offset + sliced.length;
	const cursor =
		nextOffset < traces.length
			? Buffer.from(String(nextOffset), "utf8").toString("base64url")
			: undefined;

	return cursor === undefined ? { traces: sliced } : { traces: sliced, cursor };
}

/**
 * 从 SQLite 查询满足 `MetricQuery` 的聚合指标行（按 `interval_ms ASC` 排列）。
 *
 * 行为要求：
 * 1. 按 `name`（以及可选 `startMin` / `startMax`）从 `telemetry_metrics` 查询行；
 * 2. 反序列化 `attributes_json`，若指定了 `query.attributes` 则筛选全部键值匹配的行，
 *    映射为 `StoredMetric[]` 返回。
 */
export function querySqliteMetrics(
	db: SqliteDatabase,
	query: MetricQuery,
): readonly StoredMetric[] {
	const conditions = ["name = ?"];
	const params: Array<string | number> = [query.name];
	if (query.startMin !== undefined) {
		conditions.push("interval_ms >= ?");
		params.push(query.startMin);
	}
	if (query.startMax !== undefined) {
		conditions.push("interval_ms <= ?");
		params.push(query.startMax);
	}

	const rows = db
		.prepare(
			`SELECT * FROM telemetry_metrics WHERE ${conditions.join(" AND ")} ORDER BY interval_ms ASC`,
		)
		.all(...params);

	const results: StoredMetric[] = [];
	const filterEntries = query.attributes ? Object.entries(query.attributes) : [];
	for (const row of rows) {
		const attributes = JSON.parse(String(row.attributes_json)) as SpanAttributes;
		if (filterEntries.length > 0 && !filterEntries.every(([k, v]) => attributes[k] === v)) {
			continue;
		}
		results.push({
			intervalMs: Number(row.interval_ms),
			name: String(row.name),
			kind: String(row.kind) as StoredMetric["kind"],
			...(row.unit !== null && row.unit !== undefined ? { unit: String(row.unit) } : {}),
			attributes,
			count: Number(row.count),
			sum: Number(row.sum),
			min: Number(row.min),
			max: Number(row.max),
		});
	}
	return results;
}

/**
 * 创建基于 SQLite 的缓冲遥测记录与查询器。
 *
 * 热路径记录（`startSpan` / `counter` / `histogram`）完全在内存中缓冲，零 SQL 阻塞；
 * 通过 `flush()` 或 `close()` 批量事务落盘到 SQLite。
 */
export async function createSqliteTelemetry(
	db: SqliteDatabase,
	options: SqliteTelemetryOptions = {},
): Promise<SqliteTelemetry> {
	ensureTelemetrySchema(db);

	const retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
	const maxQueuedSpans = options.maxQueuedSpans ?? DEFAULT_MAX_QUEUED_SPANS;
	const scopeId = randomUUID();
	let nextTraceSeq = 0;
	let nextSpanSeq = 0;
	let closed = false;
	let droppedSpans = 0;
	let droppedMeasurements = 0;

	const identities = new WeakMap<TelemetryContext, SpanIdentity>();
	const pendingSpans: StoredSpan[] = [];
	const metricBuckets = new Map<string, PendingMetricBucket>();

	const propagation: TelemetryPropagation = {
		inject(context: TelemetryContext): TelemetryCarrier | undefined {
			const identity = identities.get(context);
			if (!identity) return undefined;
			return {
				[CARRIER_TRACE]: identity.traceId,
				[CARRIER_SPAN]: identity.spanId,
			};
		},
		extract(carrier: TelemetryCarrier | undefined): TelemetryContext {
			if (!carrier) return telemetry;
			const traceId = carrier[CARRIER_TRACE];
			const spanId = carrier[CARRIER_SPAN];
			if (typeof traceId !== "string" || typeof spanId !== "string" || !traceId || !spanId) {
				return telemetry;
			}
			const identity: SpanIdentity = { traceId, spanId };
			const extracted: TelemetryContext = {
				metrics,
				propagation,
				startSpan: (spanOptions, cb) => runSpan(identity, spanOptions, cb),
			};
			identities.set(extracted, identity);
			return extracted;
		},
	};

	const recordMeasurement = (
		kind: "counter" | "upDownCounter" | "histogram",
		name: string,
		value: number,
		attributes: SpanAttributes | undefined,
		unit?: string,
	): void => {
		if (closed) return;
		const accepted = recordMetricBucket(metricBuckets, {
			kind,
			name,
			unit,
			value,
			attributes,
			nowMs: telemetryNow(),
			maxBuckets: maxQueuedSpans,
		});
		if (!accepted) droppedMeasurements += 1;
	};

	const metrics: TelemetryMetrics = {
		counter(name: string, opts?: InstrumentOptions): TelemetryCounter {
			return {
				add: (value, attrs) => recordMeasurement("counter", name, value, attrs, opts?.unit),
			};
		},
		upDownCounter(name: string, opts?: InstrumentOptions): TelemetryUpDownCounter {
			return {
				add: (value, attrs) => recordMeasurement("upDownCounter", name, value, attrs, opts?.unit),
			};
		},
		histogram(name: string, opts?: HistogramOptions): TelemetryHistogram {
			return {
				record: (value, attrs) => recordMeasurement("histogram", name, value, attrs, opts?.unit),
			};
		},
	};

	async function runSpan<T>(
		parent: SpanIdentity | undefined,
		spanOptions: SpanOptions,
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T> {
		const traceId = parent ? parent.traceId : `${scopeId}:${++nextTraceSeq}`;
		const spanId = `${scopeId}:${++nextSpanSeq}`;
		const identity: SpanIdentity = { traceId, spanId };
		const startedMs = telemetryNow();
		const attributes: SpanAttributes = canonicalAttributesJson(spanOptions.attributes).cleaned;
		const events: Array<{
			readonly name: string;
			readonly timeMs: number;
			readonly attributes: SpanAttributes;
		}> = [];
		const links: Array<{
			readonly traceId: string;
			readonly spanId: string;
			readonly attributes?: SpanAttributes;
		}> = [];
		let status: SpanStatus = { status: "ok" };
		let statusExplicit = false;
		let settled = false;

		const appendLink = (link: SpanLink): void => {
			if (settled) return;
			const carrier = propagation.inject(link.context);
			if (!carrier) return;
			const linkAttrs = canonicalAttributesJson(link.attributes).cleaned;
			links.push({
				traceId: carrier[CARRIER_TRACE],
				spanId: carrier[CARRIER_SPAN],
				...(Object.keys(linkAttrs).length > 0 ? { attributes: linkAttrs } : {}),
			});
		};

		if (spanOptions.links) {
			for (const link of spanOptions.links) appendLink(link);
		}

		const span: TelemetrySpan = {
			metrics,
			propagation,
			startSpan: (childOptions, cb) => runSpan(identity, childOptions, cb),
			addLink: appendLink,
			addEvent: (name, eventAttrs) => {
				if (settled) return;
				const timeMs = Math.max(0, Math.round((telemetryNow() - startedMs) * 1000) / 1000);
				events.push({
					name,
					timeMs,
					attributes: canonicalAttributesJson(eventAttrs).cleaned,
				});
			},
			setAttributes: (extraAttrs) => {
				if (settled) return;
				Object.assign(attributes, canonicalAttributesJson(extraAttrs).cleaned);
			},
			setStatus: (nextStatus) => {
				if (settled) return;
				status = nextStatus;
				statusExplicit = true;
			},
		};

		identities.set(span, identity);

		try {
			return await callback(span);
		} catch (error) {
			if (!statusExplicit) {
				status = {
					status: "error",
					error:
						error instanceof Error
							? { name: error.name, message: error.message }
							: { name: "Error", message: String(error) },
				};
			}
			throw error;
		} finally {
			settled = true;
			if (!closed) {
				if (pendingSpans.length >= maxQueuedSpans) {
					droppedSpans += 1;
				} else {
					pendingSpans.push({
						id: spanId,
						traceId,
						...(parent ? { parentId: parent.spanId } : {}),
						name: spanOptions.name,
						startedMs,
						endedMs: Math.max(startedMs, telemetryNow()),
						attributes: { ...attributes },
						events: [...events],
						links: [...links],
						status,
					});
				}
			}
		}
	}

	const telemetry: SqliteTelemetry = {
		metrics,
		propagation,
		get droppedSpans() {
			return droppedSpans;
		},
		get droppedMeasurements() {
			return droppedMeasurements;
		},
		startSpan: (spanOptions, cb) => runSpan(undefined, spanOptions, cb),
		async flush(): Promise<void> {
			flushBuffers(db, pendingSpans, metricBuckets, {
				nowMs: telemetryNow(),
				retentionMs,
				includePartialIntervals: false,
			});
		},
		async close(): Promise<void> {
			if (closed) return;
			closed = true;
			flushBuffers(db, pendingSpans, metricBuckets, {
				nowMs: telemetryNow(),
				retentionMs,
				includePartialIntervals: true,
			});
		},
		async getTrace(traceId: string): Promise<StoredTrace | undefined> {
			return querySqliteTrace(db, traceId);
		},
		async findTraces(query?: TraceQuery) {
			return querySqliteTraces(db, query);
		},
		async findMetrics(query: MetricQuery) {
			return querySqliteMetrics(db, query);
		},
	};

	return telemetry;
}
