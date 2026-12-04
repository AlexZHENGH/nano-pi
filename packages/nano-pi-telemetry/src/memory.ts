import { randomUUID } from "node:crypto";
import type {
	HistogramOptions,
	InstrumentOptions,
	MetricQuery,
	SpanAttributes,
	// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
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
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		parent: SpanIdentity | undefined,
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		options: SpanOptions,
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T> {
		// TODO: 实现 Span 生命周期、父子挂接、事件微秒偏移、跨 Trace 链接与异常自动标 error。
		void this.scopeId;
		void this.nextTraceSeq;
		void this.nextSpanSeq;
		void this.nextEndSeq;
		void this.identities;
		void this.storedSpans;
		void this.recordedSpans;
		void cleanAttributes;
		void identityToCarrier;
		throw new Error("尚未实现 InMemoryTelemetryContext.runSpan()");
	}

	startSpan<T>(
		options: SpanOptions,
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T> {
		return this.runSpan(undefined, options, callback);
	}

	/**
	 * 为已知 Span 或还原的父上下文导出独立的 `TelemetryCarrier`。
	 *
	 * 行为要求：从 `this.identities.get(context)` 查找身份；找到时返回 `identityToCarrier(identity)`，否则返回 `undefined`。
	 */
	inject(
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		context: TelemetryContext,
	): TelemetryCarrier | undefined {
		// TODO: 从 WeakMap 提取身份并编码为独立 TelemetryCarrier。
		throw new Error("尚未实现 InMemoryTelemetryContext.inject()");
	}

	/**
	 * 从载体还原父上下文；载体缺失或缺少合法字符串 `nano-trace` / `nano-span` 时回退到当前根记录器 `this`。
	 *
	 * 行为要求：构造一个轻量 `TelemetryContext` 对象，在 `this.identities` 中登记解析出的 `SpanIdentity`，
	 * 其 `startSpan()` 委托给 `this.runSpan(identity, options, callback)`。
	 */
	extract(
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		carrier: TelemetryCarrier | undefined,
	): TelemetryContext {
		// TODO: 解析载体并返回一个绑定该父身份的 TelemetryContext。
		void CARRIER_TRACE;
		void CARRIER_SPAN;
		void CARRIER_SCOPE;
		throw new Error("尚未实现 InMemoryTelemetryContext.extract()");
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

	/**
	 * 按 `traceId` 查询单条 Trace 及其按 `startedMs` 排序的全部 `StoredSpan`；不存在时返回 `undefined`。
	 */
	async getTrace(
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		traceId: string,
	): Promise<StoredTrace | undefined> {
		// TODO: 从 this.storedSpans 按 traceId 聚合与排序。
		throw new Error("尚未实现 InMemoryTelemetryContext.getTrace()");
	}

	/**
	 * 按 `TraceQuery` 过滤并分页返回内存中的 Trace 列表（按最早 Span 倒序排列）。
	 *
	 * 行为要求：
	 * 1. 按 `traceId` 将 `this.storedSpans` 分组为 `StoredTrace`，每条 Trace 内 Span 按 `startedMs` 升序排列；
	 * 2. 按 `query?.errors`、`query?.name`、`query?.attributes`、`query?.startMin`、`query?.startMax` 过滤；
	 * 3. 按每条 Trace 最早 Span 的 `startedMs` 降序排列，应用 `limit`（默认 20）与可选 `cursor` 分页返回。
	 */
	async findTraces(
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		query?: TraceQuery,
	): Promise<{ readonly traces: readonly StoredTrace[]; readonly cursor?: string }> {
		// TODO: 实现内存 Trace 分组、过滤与分页查询。
		throw new Error("尚未实现 InMemoryTelemetryContext.findTraces()");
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
