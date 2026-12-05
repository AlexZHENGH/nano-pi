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
		// TODO: 返回冻结的空操作计数器单例 NOOP_COUNTER。
		void NOOP_COUNTER;
		throw new Error("尚未实现 NOOP_TELEMETRY_METRICS");
	},
	upDownCounter(): TelemetryUpDownCounter {
		// TODO: 返回冻结的空操作双向计数器单例 NOOP_UP_DOWN_COUNTER。
		void NOOP_UP_DOWN_COUNTER;
		throw new Error("尚未实现 NOOP_TELEMETRY_METRICS");
	},
	histogram(): TelemetryHistogram {
		// TODO: 返回冻结的空操作直方图单例 NOOP_HISTOGRAM。
		void NOOP_HISTOGRAM;
		throw new Error("尚未实现 NOOP_TELEMETRY_METRICS");
	},
});

/**
 * 零开销空操作上下文传播器。
 *
 * 行为要求：`inject()` 始终返回 `undefined`；`extract()` 始终返回 `NOOP_TELEMETRY_CONTEXT`。
 */
export const NOOP_TELEMETRY_PROPAGATION: TelemetryPropagation = Object.freeze({
	inject() {
		// TODO: 返回 undefined。
		throw new Error("尚未实现 NOOP_TELEMETRY_PROPAGATION");
	},
	extract(): TelemetryContext {
		// TODO: 返回 NOOP_TELEMETRY_CONTEXT。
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
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T> {
		// TODO: 直接执行 callback(NOOP_SPAN) 并包装为 Promise 返回（同步抛错也应转为 reject）。
		void NOOP_SPAN;
		throw new Error("尚未实现 NOOP_TELEMETRY_CONTEXT.startSpan()");
	},
});
