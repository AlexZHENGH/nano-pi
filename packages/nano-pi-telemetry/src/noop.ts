import type {
	TelemetryContext,
	TelemetryCounter,
	TelemetryHistogram,
	TelemetryMetrics,
	TelemetryPropagation,
	TelemetrySpan,
	TelemetryUpDownCounter,
} from "./types.ts";

/** 空操作计数器：忽略所有增量写入。 */
const NOOP_COUNTER: TelemetryCounter = Object.freeze({
	add() {},
});

/** 空操作双向计数器：忽略所有增减写入。 */
const NOOP_UP_DOWN_COUNTER: TelemetryUpDownCounter = Object.freeze({
	add() {},
});

/** 空操作直方图：忽略所有采样记录。 */
const NOOP_HISTOGRAM: TelemetryHistogram = Object.freeze({
	record() {},
});

/**
 * 零开销空操作指标工厂。
 *
 * 行为要求：`counter()`、`upDownCounter()`、`histogram()` 直接返回对应的冻结空操作单例，
 * 不分配新对象、不记录任何测量值。
 */
export const NOOP_TELEMETRY_METRICS: TelemetryMetrics = Object.freeze({
	counter(): TelemetryCounter {
		return NOOP_COUNTER;
	},
	upDownCounter(): TelemetryUpDownCounter {
		return NOOP_UP_DOWN_COUNTER;
	},
	histogram(): TelemetryHistogram {
		return NOOP_HISTOGRAM;
	},
});

/**
 * 零开销空操作上下文传播器。
 *
 * 行为要求：`inject()` 始终返回 `undefined`；`extract()` 始终返回 `NOOP_TELEMETRY_CONTEXT`。
 */
export const NOOP_TELEMETRY_PROPAGATION: TelemetryPropagation = Object.freeze({
	inject() {
		return undefined;
	},
	extract(): TelemetryContext {
		return NOOP_TELEMETRY_CONTEXT;
	},
});

/** 冻结的空操作 Span 单例：所有写入方法均为空操作，`startSpan()` 透传自身。 */
const NOOP_SPAN: TelemetrySpan = Object.freeze({
	metrics: NOOP_TELEMETRY_METRICS,
	propagation: NOOP_TELEMETRY_PROPAGATION,
	startSpan<T>(
		_options: Parameters<TelemetryContext["startSpan"]>[0],
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T> {
		return Promise.resolve().then(() => callback(NOOP_SPAN));
	},
	addLink() {},
	addEvent() {},
	setAttributes() {},
	setStatus() {},
});

/**
 * 零开销空操作遥测根上下文。
 *
 * 行为要求：`metrics` 指向 `NOOP_TELEMETRY_METRICS`，`propagation` 指向 `NOOP_TELEMETRY_PROPAGATION`，
 * `startSpan()` 直接把冻结单例 `NOOP_SPAN` 交给 `callback` 并以 Promise 返回其结果。
 */
export const NOOP_TELEMETRY_CONTEXT: TelemetryContext = Object.freeze({
	metrics: NOOP_TELEMETRY_METRICS,
	propagation: NOOP_TELEMETRY_PROPAGATION,
	startSpan<T>(
		_options: Parameters<TelemetryContext["startSpan"]>[0],
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T> {
		return Promise.resolve().then(() => callback(NOOP_SPAN));
	},
});
