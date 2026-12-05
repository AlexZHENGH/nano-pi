import { NOOP_TELEMETRY_CONTEXT, type SpanOptions, type TelemetrySpan } from "nano-pi-telemetry";

/**
 * 显式调用上下文：携带可选的取消信号 `abortSignal` 与当前活跃的遥测 `telemetry` Span。
 */
export type Context = {
	/** 当上下文被取消时触发中断的信号；永不取消的根上下文中为 `undefined`。 */
	readonly abortSignal?: AbortSignal;
	/** 当前调用链关联的活跃遥测 Span；未绑定时回退到 `NOOP_TELEMETRY_CONTEXT`。 */
	readonly telemetry?: TelemetrySpan;
};

/** 永不取消的根上下文，用于无超时或无取消需求的普通调用。 */
export const BACKGROUND_CONTEXT: Context = Object.freeze({});

/**
 * 从父上下文派生一个携带指定遥测 Span 的子上下文，不改变原有取消信号。
 */
export function withTelemetry<T extends TelemetrySpan>(
	telemetry: T,
	parent: Context = BACKGROUND_CONTEXT,
): Context & { readonly telemetry: T } {
	return {
		...parent,
		telemetry,
	};
}

/**
 * 在当前 `context` 的遥测父级下启动一个子 Span，并把携带该子 Span 的派生 `Context` 传给 `fn`。
 */
export function traceIn<T>(
	options: SpanOptions,
	fn: (context: Context & { readonly telemetry: TelemetrySpan }) => T | Promise<T>,
	parent: Context = BACKGROUND_CONTEXT,
): Promise<T> {
	const telemetryParent = parent.telemetry ?? NOOP_TELEMETRY_CONTEXT;
	return telemetryParent.startSpan(options, (span) => fn(withTelemetry(span, parent)));
}

/**
 * 从父上下文派生一个可手动取消的子上下文。
 *
 * 若父上下文自身已被取消（或稍后取消），子上下文也会联动取消。
 */
export function withCancel(parent: Context = BACKGROUND_CONTEXT): {
	context: Context;
	cancel: (reason?: unknown) => void;
} {
	const controller = new AbortController();

	// 若父上下文已经取消，立即同步中断子控制器；否则监听父信号实现级联取消。
	const parentSignal = parent.abortSignal;
	if (parentSignal) {
		if (parentSignal.aborted) {
			controller.abort(parentSignal.reason);
		} else {
			parentSignal.addEventListener(
				"abort",
				() => {
					controller.abort(parentSignal.reason);
				},
				{ once: true },
			);
		}
	}

	return {
		context: {
			...parent,
			abortSignal: controller.signal,
		},
		cancel: (reason?: unknown) => {
			if (!controller.signal.aborted) {
				controller.abort(reason);
			}
		},
	};
}
