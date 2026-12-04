/** 遥测属性允许的标量或同构标量数组值类型。 */
export type AttributeValue =
	| string
	| number
	| boolean
	| readonly string[]
	| readonly number[]
	| readonly boolean[];

/** Span、事件或指标附带的键值对属性字典（值为 `undefined` 时忽略）。 */
export type SpanAttributes = {
	[name: string]: AttributeValue | undefined;
};

/** 跨进程/跨 Worker 传播用的纯字符串载体，可直接经 JSON 序列化传输。 */
export type TelemetryCarrier = Record<string, string>;

/** 遥测上下文传播能力：将活跃或已结束的上下文编码为载体，或从载体恢复父上下文。 */
export type TelemetryPropagation = {
	/** 为已知 Span 或还原的父上下文生成独立载体；未知上下文返回 `undefined`。 */
	inject(context: TelemetryContext): TelemetryCarrier | undefined;
	/** 从载体还原父上下文；载体缺失或格式非法时安全回退到根上下文。 */
	extract(carrier: TelemetryCarrier | undefined): TelemetryContext;
};

/** 跨 Trace 因果链接描述符。 */
export type SpanLink = {
	readonly context: TelemetryContext;
	readonly attributes?: SpanAttributes;
};

/** 启动一个新 Span 的入参选项。 */
export type SpanOptions = {
	readonly name: string;
	readonly attributes?: SpanAttributes;
	readonly links?: readonly SpanLink[];
};

/** Span 最终执行状态：正常完成为 `"ok"`，失败时可附带错误名与消息。 */
export type SpanStatus =
	| { readonly status: "ok" }
	| {
			readonly status: "error";
			readonly error?: {
				readonly name: string;
				readonly message: string;
			};
	  };

/** 指标工具通用元数据选项。 */
export type InstrumentOptions = {
	readonly description?: string;
	readonly unit?: string;
};

/** 直方图指标选项：额外支持声明桶边界提示（`boundaries`）。 */
export type HistogramOptions = InstrumentOptions & {
	readonly boundaries?: readonly number[];
};

/** 单调递增计数器接口。 */
export type TelemetryCounter = {
	add(value: number, attributes?: SpanAttributes): void;
};

/** 可增可减存量计数器接口。 */
export type TelemetryUpDownCounter = {
	add(value: number, attributes?: SpanAttributes): void;
};

/** 数值分布直方图接口（支持可选关联 `TelemetryContext`）。 */
export type TelemetryHistogram = {
	record(value: number, attributes?: SpanAttributes, context?: TelemetryContext): void;
};

/** 遥测指标工厂接口。 */
export type TelemetryMetrics = {
	counter(name: string, options?: InstrumentOptions): TelemetryCounter;
	upDownCounter(name: string, options?: InstrumentOptions): TelemetryUpDownCounter;
	histogram(name: string, options?: HistogramOptions): TelemetryHistogram;
};

/**
 * 已落盘/已结束的 Span 快照（与具体记录器解耦）。
 *
 * 时间戳单位为毫秒并保留微秒精度（`telemetryNow()`）；事件时间 `timeMs` 相对 `startedMs` 偏移。
 */
export type StoredSpan = {
	readonly id: string;
	readonly traceId: string;
	readonly parentId?: string;
	readonly name: string;
	readonly startedMs: number;
	readonly endedMs: number;
	readonly attributes: SpanAttributes;
	readonly events: readonly {
		readonly name: string;
		readonly timeMs: number;
		readonly attributes: SpanAttributes;
	}[];
	readonly links: readonly {
		readonly traceId: string;
		readonly spanId: string;
		readonly attributes?: SpanAttributes;
	}[];
	readonly status: SpanStatus;
};

/** 由同一 `traceId` 下的全部 `StoredSpan` 组成的完整追踪记录。 */
export type StoredTrace = {
	readonly traceId: string;
	readonly spans: readonly StoredSpan[];
};

/** 遥测存储的 Trace 分页过滤条件。 */
export type TraceQuery = {
	/** 按最早 Span 名称精确过滤。 */
	readonly name?: string;
	/** 要求 Trace 中存在至少一个 Span 同时匹配这里的所有键值。 */
	readonly attributes?: Readonly<Record<string, string | number | boolean>>;
	/** 设为 `true` 时仅返回包含至少一个 `status: "error"` Span 的 Trace。 */
	readonly errors?: true;
	/** 最早 Span 开始时间的下界（含）。 */
	readonly startMin?: number;
	/** 最早 Span 开始时间的上界（含）。 */
	readonly startMax?: number;
	/** 每页条数，默认 20。 */
	readonly limit?: number;
	/** 上一页返回的不透明游标字符串。 */
	readonly cursor?: string;
};

/** 遥测存储的指标查询条件。 */
export type MetricQuery = {
	readonly name: string;
	readonly startMin?: number;
	readonly startMax?: number;
	readonly attributes?: Readonly<Record<string, string | number | boolean>>;
};

/** 聚合后的存储指标行（按时间桶与维度属性汇总 `count`/`sum`/`min`/`max`）。 */
export type StoredMetric = {
	readonly intervalMs: number;
	readonly name: string;
	readonly kind: "counter" | "upDownCounter" | "histogram";
	readonly unit?: string;
	readonly attributes: SpanAttributes;
	readonly count: number;
	readonly sum: number;
	readonly min: number;
	readonly max: number;
};

/** 与具体存储后端解耦的只读遥测查询契约。 */
export type TelemetryStore = {
	findTraces(query?: TraceQuery): Promise<{
		readonly traces: readonly StoredTrace[];
		readonly cursor?: string;
	}>;
	getTrace(traceId: string): Promise<StoredTrace | undefined>;
	findMetrics(query: MetricQuery): Promise<readonly StoredMetric[]>;
};

/** 厂商中立的遥测根上下文契约。 */
export type TelemetryContext = {
	readonly metrics?: TelemetryMetrics;
	readonly propagation?: TelemetryPropagation;
	startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T>;
};

/** 活跃的追踪 Span：本身也是 `TelemetryContext`，可直接调用 `startSpan()` 派生子 Span。 */
export type TelemetrySpan = TelemetryContext & {
	addLink(link: SpanLink): void;
	addEvent(name: string, attributes?: SpanAttributes): void;
	setAttributes(attributes: SpanAttributes): void;
	setStatus(status: SpanStatus): void;
};
