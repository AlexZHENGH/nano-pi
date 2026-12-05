import {
	NOOP_TELEMETRY_CONTEXT,
	type SpanOptions,
	type TelemetryContext,
	type TelemetrySpan,
} from "nano-pi-telemetry";

/**
 * 携带在 `Context` 上的强类型键。
 *
 * `valueType` 仅用于编译期区分不同值类型的键，防止不同类型的 `ContextKey` 彼此互换。
 */
export type ContextKey<T> = {
	readonly token: symbol;
	readonly valueType?: (value: T) => T;
};

/**
 * 显式传递的不可变调用上下文（类似 Go `context.Context` 的键值链）。
 *
 * 承载取消信号 `abortSignal`、当前活跃的遥测 Span `telemetry` 与通用类型键 `value(key)`。
 */
export type Context = {
	/** 当上下文被取消时触发中断的信号；永不取消的根上下文中为 `undefined`。 */
	readonly abortSignal: AbortSignal | undefined;
	/** 当前调用链关联的活跃遥测上下文；未绑定时回退到 `NOOP_TELEMETRY_CONTEXT`。 */
	readonly telemetry: TelemetryContext;
	/** 按类型键向上回溯查找绑定的值；未绑定时返回 `undefined`。 */
	value<T>(key: ContextKey<T>): T | undefined;
	toString(): string;
};

const ABORT_SIGNAL_CONTEXT_KEY: ContextKey<AbortSignal | undefined> = Object.freeze({
	token: Symbol("chord.abortSignal"),
});

const TELEMETRY_CONTEXT_KEY: ContextKey<TelemetryContext> = Object.freeze({
	token: Symbol("chord.telemetry"),
});

abstract class BaseContext implements Context {
	abstract value<T>(key: ContextKey<T>): T | undefined;
	abstract toString(): string;

	get abortSignal(): AbortSignal | undefined {
		return this.value(ABORT_SIGNAL_CONTEXT_KEY);
	}

	get telemetry(): TelemetryContext {
		return this.value(TELEMETRY_CONTEXT_KEY) ?? NOOP_TELEMETRY_CONTEXT;
	}
}

class EmptyContext extends BaseContext {
	private readonly name: string;

	constructor(name: string) {
		super();
		this.name = name;
	}

	value<T>(_key: ContextKey<T>): T | undefined {
		return undefined;
	}

	toString(): string {
		return this.name;
	}
}

class ContextValue<T> extends BaseContext {
	private readonly parent: Context;
	private readonly key: ContextKey<T>;
	private readonly val: T;

	constructor(parent: Context, key: ContextKey<T>, value: T) {
		super();
		this.parent = parent;
		this.key = key;
		this.val = value;
	}

	value<Value>(key: ContextKey<Value>): Value | undefined {
		if (key.token === this.key.token) return this.val as unknown as Value;
		return this.parent.value(key);
	}

	toString(): string {
		return `${this.parent}.WithValue(${this.key.token.description ?? "anonymous"})`;
	}
}

/** 永不取消的根上下文，用于无超时或无取消需求的普通调用。 */
export const BACKGROUND_CONTEXT: Context = new EmptyContext("[Context BACKGROUND_CONTEXT]");

/** 占位根上下文，用于尚未明确取消边界的临时调用点。 */
export const TODO_CONTEXT: Context = new EmptyContext("[Context TODO_CONTEXT]");

/** 创建一个强类型的上下文键。 */
export function createContextKey<T>(description: string): ContextKey<T> {
	return Object.freeze({ token: Symbol(description) });
}

/** 从父上下文派生一个附加或覆盖指定键值的新上下文，不修改父上下文。 */
export function withContextValue<T>(
	key: ContextKey<T>,
	value: T,
	parent: Context = BACKGROUND_CONTEXT,
): Context {
	return new ContextValue(parent, key, value);
}

/**
 * 从父上下文派生一个携带指定遥测上下文的子上下文，不改变原有取消信号与其余键值。
 */
export function withTelemetry<T extends TelemetryContext>(
	telemetry: T,
	parent: Context = BACKGROUND_CONTEXT,
): Context & { readonly telemetry: T } {
	return withContextValue(TELEMETRY_CONTEXT_KEY, telemetry, parent) as Context & {
		readonly telemetry: T;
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
	return parent.telemetry.startSpan(options, (span) => fn(withTelemetry(span, parent)));
}

/**
 * 从父上下文派生一个绑定 `signal` 的子上下文；若父上下文已有取消信号，则任一信号触发都会中断。
 */
export function withAbortSignal(
	signal: AbortSignal,
	context: Context = BACKGROUND_CONTEXT,
): Context {
	const parentSignal = context.abortSignal;
	const combined = parentSignal === undefined ? signal : AbortSignal.any([parentSignal, signal]);
	return withContextValue(ABORT_SIGNAL_CONTEXT_KEY, combined, context);
}

/**
 * 派生一个清除取消信号但保留其余键值的子上下文，仅用于必须执行完毕的清理逻辑。
 */
export function withoutAbortSignal(context: Context): Context {
	return withContextValue(ABORT_SIGNAL_CONTEXT_KEY, undefined, context);
}

/**
 * 从父上下文派生一个可手动取消的子上下文。
 *
 * 若父上下文自身已被取消（或稍后取消），子上下文也会联动取消。
 */
export function withCancel(parent: Context = BACKGROUND_CONTEXT): {
	readonly context: Context;
	readonly cancel: (reason?: unknown) => void;
} {
	const controller = new AbortController();
	return {
		context: withAbortSignal(controller.signal, parent),
		cancel: (reason?: unknown) => {
			if (!controller.signal.aborted) {
				controller.abort(reason);
			}
		},
	};
}

function abortError(signal: AbortSignal): Error {
	const reason: unknown = signal.reason;
	return reason instanceof Error
		? reason
		: new DOMException("The operation was aborted", "AbortError");
}

/**
 * 等待 `promise` 完成，或在 `context` 被取消时立即以中止异常拒绝当前等待者。
 *
 * 取消只会结束本次等待，不会反向取消底层的异步任务。
 */
export function awaitWithContext<T>(promise: Promise<T>, context: Context): Promise<T> {
	const signal = context.abortSignal;
	if (signal === undefined) return promise;
	if (signal.aborted) {
		// 吞掉后续可能产生的未处理拒绝，避免被放弃的工作拖垮进程。
		void promise.catch(() => {});
		return Promise.reject(abortError(signal));
	}
	return new Promise<T>((resolve, reject) => {
		const onAbort = (): void => reject(abortError(signal));
		signal.addEventListener("abort", onAbort, { once: true });
		void promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener("abort", onAbort);
				reject(error);
			},
		);
	});
}
