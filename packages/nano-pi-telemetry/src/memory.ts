import { randomUUID } from "node:crypto";
import type {
	HistogramOptions,
	InstrumentOptions,
	MetricQuery,
	SpanAttributes,
	SpanLink,
	SpanOptions,
	SpanStatus,
	StoredMetric,
	StoredSpan,
	StoredTrace,
	TelemetryCarrier,
	TelemetryContext,
	TelemetryCounter,
	TelemetryHistogram,
	TelemetryMetrics,
	TelemetryPropagation,
	TelemetrySpan,
	TelemetryStore,
	TelemetryUpDownCounter,
	TraceQuery,
} from "./types.ts";

/** 内存适配器记录的单条事件快照。 */
export type RecordedTelemetryEvent = {
	readonly name: string;
	readonly attributes: Readonly<SpanAttributes>;
};

/** 内存适配器记录的单条跨 Trace 链接快照。 */
export type RecordedTelemetryLink = {
	readonly context: Readonly<TelemetryCarrier>;
	readonly attributes: Readonly<SpanAttributes>;
};

/** 内存适配器记录的 Span 快照（供 `getSpans()` 断言）。 */
export type RecordedTelemetrySpan = {
	readonly id: number;
	readonly parentId: number | null;
	readonly context: Readonly<TelemetryCarrier>;
	readonly parentContext: Readonly<TelemetryCarrier> | null;
	readonly links: readonly RecordedTelemetryLink[];
	readonly name: string;
	readonly attributes: Readonly<SpanAttributes>;
	readonly events: readonly RecordedTelemetryEvent[];
	readonly status: SpanStatus;
	readonly settled: boolean;
	readonly endSequence?: number;
};

/** 内存适配器记录的原始指标测量快照（供 `getMetrics()` 断言）。 */
export type RecordedTelemetryMeasurement = {
	readonly kind: "counter" | "upDownCounter" | "histogram";
	readonly name: string;
	readonly description?: string;
	readonly unit?: string;
	readonly boundaries?: readonly number[];
	readonly value: number;
	readonly attributes: Readonly<SpanAttributes>;
	readonly context: Readonly<TelemetryCarrier> | null;
};

/** 内部载体身份：记录 Span 所属的 `traceId`、`spanId` 与所属记录器 `scopeId`。 */
type SpanIdentity = {
	readonly traceId: string;
	readonly spanId: string;
	readonly scopeId: string;
	readonly localId?: number;
};

const CARRIER_TRACE = "nano-trace";
const CARRIER_SPAN = "nano-span";
const CARRIER_SCOPE = "nano-scope";

const wallAnchorMs = Date.now();
const perfAnchorMs = performance.now();

/**
 * 返回以毫秒为单位、精确到微秒（小数点后 3 位）的单调墙钟时间戳。
 *
 * 当 `performance.now()` 与 `Date.now()` 偏差在 10ms 以内时保持微秒级单调递增；
 * 若系统时钟发生跳变，则回退到 `Date.now()`。
 */
export function telemetryNow(): number {
	const perfNow = wallAnchorMs + (performance.now() - perfAnchorMs);
	const wallNow = Date.now();
	const chosen = Math.abs(perfNow - wallNow) <= 10 ? perfNow : wallNow;
	return Math.round(chosen * 1000) / 1000;
}

/** 过滤掉值为 `undefined` 的键并返回浅拷贝属性对象。 */
function cleanAttributes(attributes?: SpanAttributes): SpanAttributes {
	const cleaned: SpanAttributes = {};
	if (!attributes) return cleaned;
	for (const [key, value] of Object.entries(attributes)) {
		if (value !== undefined) {
			cleaned[key] = Array.isArray(value) ? [...value] : value;
		}
	}
	return cleaned;
}

/** 将内部身份编码为独立的 JSON 可序列化载体对象。 */
function identityToCarrier(identity: SpanIdentity): TelemetryCarrier {
	return {
		[CARRIER_SCOPE]: identity.scopeId,
		[CARRIER_TRACE]: identity.traceId,
		[CARRIER_SPAN]: identity.spanId,
	};
}

/**
 * 与后端无关的内存遥测参考实现。
 *
 * 同时实现 `TelemetryContext`、`TelemetryPropagation`、`TelemetryMetrics` 与 `TelemetryStore`，
 * 适用于单元测试、教学示范以及作为 SQLite 遥测适配器的参照基准。
 */
export class InMemoryTelemetryContext
	implements TelemetryContext, TelemetryPropagation, TelemetryMetrics, TelemetryStore
{
	readonly metrics: TelemetryMetrics = this;
	readonly propagation: TelemetryPropagation = this;

	private readonly scopeId = randomUUID();
	private nextTraceSeq = 0;
	private nextSpanSeq = 0;
	private nextEndSeq = 0;
	private readonly identities = new WeakMap<TelemetryContext, SpanIdentity>();
	private readonly storedSpans: StoredSpan[] = [];
	private readonly recordedSpans: RecordedTelemetrySpan[] = [];
	private readonly measurements: RecordedTelemetryMeasurement[] = [];

	/**
	 * 在指定父身份（缺省时开启新 Trace）下启动并托管一个 Span。
	 *
	 * 行为要求：
	 * 1. 若无 `parent`，生成新 `traceId = "${this.scopeId}:${++this.nextTraceSeq}"`；否则沿用 `parent.traceId`；
	 * 2. 分配 `localId = ++this.nextSpanSeq` 与 `spanId = String(localId)`，记录 `startedMs = telemetryNow()`；
	 * 3. 构造 `TelemetrySpan` 实例并在 `this.identities` 中注册其 `SpanIdentity`，支持：
	 *    - `startSpan()`：把当前 Span 的 `SpanIdentity` 作为 `parent` 递归调用 `runSpan()`；
	 *    - `addEvent(name, attrs)`：记录相对偏移 `timeMs = Math.max(0, telemetryNow() - startedMs)`；
	 *    - `setAttributes(attrs)`：合并非 `undefined` 属性；
	 *    - `setStatus(status)`：覆盖当前状态；
	 *    - `addLink(link)`：通过 `this.inject(link.context)` 提取目标 `traceId`/`spanId` 并追加到 `links`；
	 * 4. 执行 `await callback(span)`：
	 *    - 若回调抛错，且调用方未显式设置状态，自动标记为 `{ status: "error", error: { name, message } }` 并重新抛出原错误；
	 *    - 在 `finally` 中冻结 `endedMs = Math.max(startedMs, telemetryNow())`，向 `storedSpans` 与 `recordedSpans` 写入快照。
	 */
	private async runSpan<T>(
		parent: SpanIdentity | undefined,
		options: SpanOptions,
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T> {
		const traceId = parent ? parent.traceId : `${this.scopeId}:${++this.nextTraceSeq}`;
		const localId = ++this.nextSpanSeq;
		const spanId = String(localId);
		const identity: SpanIdentity = {
			traceId,
			spanId,
			scopeId: this.scopeId,
			localId,
		};
		const startedMs = telemetryNow();
		const attributes = cleanAttributes(options.attributes);
		const storedEvents: Array<{
			readonly name: string;
			readonly timeMs: number;
			readonly attributes: SpanAttributes;
		}> = [];
		const recordedEvents: RecordedTelemetryEvent[] = [];
		const storedLinks: Array<{
			readonly traceId: string;
			readonly spanId: string;
			readonly attributes?: SpanAttributes;
		}> = [];
		const recordedLinks: RecordedTelemetryLink[] = [];
		let status: SpanStatus = { status: "ok" };
		let statusExplicit = false;
		let settled = false;

		const appendLink = (link: SpanLink): void => {
			if (settled) return;
			const carrier = this.inject(link.context);
			if (!carrier) return;
			const linkAttrs = cleanAttributes(link.attributes);
			storedLinks.push({
				traceId: carrier[CARRIER_TRACE],
				spanId: carrier[CARRIER_SPAN],
				...(Object.keys(linkAttrs).length > 0 ? { attributes: linkAttrs } : {}),
			});
			recordedLinks.push({
				context: carrier,
				attributes: linkAttrs,
			});
		};

		if (options.links) {
			for (const link of options.links) appendLink(link);
		}

		const span: TelemetrySpan = {
			metrics: this.metrics,
			propagation: this.propagation,
			startSpan: (childOptions, childCallback) =>
				this.runSpan(identity, childOptions, childCallback),
			addLink: appendLink,
			addEvent: (name, eventAttrs) => {
				if (settled) return;
				const cleaned = cleanAttributes(eventAttrs);
				const timeMs = Math.max(0, Math.round((telemetryNow() - startedMs) * 1000) / 1000);
				storedEvents.push({ name, timeMs, attributes: cleaned });
				recordedEvents.push({ name, attributes: cleaned });
			},
			setAttributes: (extraAttrs) => {
				if (settled) return;
				Object.assign(attributes, cleanAttributes(extraAttrs));
			},
			setStatus: (nextStatus) => {
				if (settled) return;
				status = nextStatus;
				statusExplicit = true;
			},
		};

		this.identities.set(span, identity);

		const storedIndex = this.storedSpans.length;
		const recordedIndex = this.recordedSpans.length;
		const parentCarrier = parent ? identityToCarrier(parent) : null;
		const ownCarrier = identityToCarrier(identity);
		const placeholderStored: StoredSpan = {
			id: spanId,
			traceId,
			...(parent ? { parentId: parent.spanId } : {}),
			name: options.name,
			startedMs,
			endedMs: startedMs,
			attributes,
			events: storedEvents,
			links: storedLinks,
			status,
		};
		this.storedSpans.push(placeholderStored);
		this.recordedSpans.push({
			id: localId,
			parentId: parent && parent.scopeId === this.scopeId ? (parent.localId ?? null) : null,
			context: ownCarrier,
			parentContext: parentCarrier,
			links: recordedLinks,
			name: options.name,
			attributes,
			events: recordedEvents,
			status,
			settled: false,
		});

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
			const endedMs = Math.max(startedMs, telemetryNow());
			const endSequence = ++this.nextEndSeq;
			this.storedSpans[storedIndex] = {
				id: spanId,
				traceId,
				...(parent ? { parentId: parent.spanId } : {}),
				name: options.name,
				startedMs,
				endedMs,
				attributes: { ...attributes },
				events: [...storedEvents],
				links: [...storedLinks],
				status,
			};
			this.recordedSpans[recordedIndex] = {
				id: localId,
				parentId: parent && parent.scopeId === this.scopeId ? (parent.localId ?? null) : null,
				context: ownCarrier,
				parentContext: parentCarrier,
				links: [...recordedLinks],
				name: options.name,
				attributes: { ...attributes },
				events: [...recordedEvents],
				status,
				settled: true,
				endSequence,
			};
		}
	}

	startSpan<T>(
		options: SpanOptions,
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T> {
		return this.runSpan(undefined, options, callback);
	}

	inject(context: TelemetryContext): TelemetryCarrier | undefined {
		const identity = this.identities.get(context);
		return identity ? identityToCarrier(identity) : undefined;
	}

	extract(carrier: TelemetryCarrier | undefined): TelemetryContext {
		if (!carrier) return this;
		const traceId = carrier[CARRIER_TRACE];
		const spanId = carrier[CARRIER_SPAN];
		const scopeId = carrier[CARRIER_SCOPE];
		if (typeof traceId !== "string" || typeof spanId !== "string" || !traceId || !spanId) {
			return this;
		}
		const localId = scopeId === this.scopeId ? Number(spanId) : undefined;
		const identity: SpanIdentity = {
			traceId,
			spanId,
			scopeId: typeof scopeId === "string" && scopeId ? scopeId : "external",
			localId: Number.isFinite(localId) ? localId : undefined,
		};
		const extracted: TelemetryContext = {
			metrics: this.metrics,
			propagation: this.propagation,
			startSpan: (options, callback) => this.runSpan(identity, options, callback),
		};
		this.identities.set(extracted, identity);
		return extracted;
	}

	counter(name: string, options?: InstrumentOptions): TelemetryCounter {
		return {
			add: (value, attributes) => {
				this.measurements.push({
					kind: "counter",
					name,
					description: options?.description,
					unit: options?.unit,
					value,
					attributes: cleanAttributes(attributes),
					context: null,
				});
			},
		};
	}

	upDownCounter(name: string, options?: InstrumentOptions): TelemetryUpDownCounter {
		return {
			add: (value, attributes) => {
				this.measurements.push({
					kind: "upDownCounter",
					name,
					description: options?.description,
					unit: options?.unit,
					value,
					attributes: cleanAttributes(attributes),
					context: null,
				});
			},
		};
	}

	histogram(name: string, options?: HistogramOptions): TelemetryHistogram {
		return {
			record: (value, attributes, context) => {
				this.measurements.push({
					kind: "histogram",
					name,
					description: options?.description,
					unit: options?.unit,
					boundaries: options?.boundaries ? [...options.boundaries] : undefined,
					value,
					attributes: cleanAttributes(attributes),
					context: context ? (this.inject(context) ?? null) : null,
				});
			},
		};
	}

	async getTrace(traceId: string): Promise<StoredTrace | undefined> {
		const spans = this.storedSpans
			.filter((span) => span.traceId === traceId)
			.sort((a, b) => a.startedMs - b.startedMs || a.id.localeCompare(b.id));
		return spans.length > 0 ? { traceId, spans } : undefined;
	}

	async findTraces(
		query?: TraceQuery,
	): Promise<{ readonly traces: readonly StoredTrace[]; readonly cursor?: string }> {
		const grouped = new Map<string, StoredSpan[]>();
		for (const span of this.storedSpans) {
			const list = grouped.get(span.traceId);
			if (list) list.push(span);
			else grouped.set(span.traceId, [span]);
		}

		const traces: StoredTrace[] = [];
		for (const [traceId, spans] of grouped) {
			spans.sort((a, b) => a.startedMs - b.startedMs || a.id.localeCompare(b.id));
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

	async findMetrics(query: MetricQuery): Promise<readonly StoredMetric[]> {
		const matched = this.measurements.filter((m) => {
			if (m.name !== query.name) return false;
			if (query.attributes) {
				for (const [k, v] of Object.entries(query.attributes)) {
					if (m.attributes[k] !== v) return false;
				}
			}
			return true;
		});
		const now = telemetryNow();
		return matched.map((m) => ({
			intervalMs: now,
			name: m.name,
			kind: m.kind,
			unit: m.unit,
			attributes: m.attributes,
			count: 1,
			sum: m.value,
			min: m.value,
			max: m.value,
		}));
	}

	/** 返回按记录顺序排列的原始指标测量快照。 */
	getMetrics(): readonly RecordedTelemetryMeasurement[] {
		return [...this.measurements];
	}

	/** 返回按开始顺序排列的内存 Span 快照。 */
	getSpans(): readonly RecordedTelemetrySpan[] {
		return [...this.recordedSpans];
	}
}
