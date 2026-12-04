import type { Context } from "./context.ts";
import { diffValues, type JsonValue, type Op } from "./delta.ts";

/** `watch()` 监听器每次收到的增量变更帧。 */
export type WatchFrame<T> =
	| {
			readonly kind: "value";
			readonly value: T;
			readonly ops: readonly Op[];
	  }
	| {
			readonly kind: "failed";
			readonly error: unknown;
	  };

/** 监听回调签名：支持同步或异步处理。 */
export type WatchListener<T> = (frame: WatchFrame<T>) => void | Promise<void>;

/** 通过 `watch(ctx)` 拿到的订阅句柄。 */
export type WatchHandle<T> = {
	/** 订阅建立那一刻捕获的初始值快照。 */
	readonly value: T;
	/** 启动异步有序帧派发。 */
	start(listener: WatchListener<T>): void;
	/** 主动结束监听。 */
	stop(): void;
	/** 监听彻底关闭（主动 `stop()`、上下文取消或引用释放）后 resolve。 */
	readonly closed: Promise<void>;
};

/** 内部变更订阅回调（供 `derive()` 与 `createWatchHandle()` 使用）。 */
export type InternalChangeListener<T> = (value: T, ops: readonly Op[]) => void;

/**
 * 可读取且可监听的响应式状态接口。
 *
 * 与官方 `@earendil-works/chord` 保持一致：既可同步读取 `.value`，也可异步 `watch(ctx)`。
 */
export type Watchable<T> = {
	readonly value: T;
	watch(ctx: Context): Promise<WatchHandle<T>>;
	/** @internal 注册内部变更监听，供派生与背压分发复用。 */
	readonly _subscribe?: (listener: InternalChangeListener<T>) => () => void;
};

/** 供 `createWatchHandle()` 接入的底层可订阅源。 */
export type WatchSource<T> = {
	getValue(): T;
	subscribe(listener: InternalChangeListener<T>): () => void;
};

/**
 * 为可订阅源创建一个支持背压折叠与上下文取消的 `WatchHandle<T>`。
 *
 * 行为要求：
 * 1. 创建时捕获初始快照 `initialValue = source.getValue()` 作为 `handle.value`；
 * 2. `start(listener)` 注册订阅后，若监听器空闲则按异步有序方式逐帧投递 `{ kind: "value", value, ops }`；
 * 3. 若监听器仍在执行（`inFlight === true`），新到达的值暂存到 `pendingValue`，
 *    待当前回调结束后，用 `diffValues(lastDelivered, pendingValue)` 一次性折叠投递最新值；
 * 4. 收到 `stop()` 或 `ctx.abortSignal` 触发中断时取消底层订阅、丢弃未派发帧，并 resolve `closed`。
 */
export function createWatchHandle<T>(source: WatchSource<T>, ctx: Context): WatchHandle<T> {
	const initialValue = source.getValue();
	let stopped = false;
	let started = false;
	let unsubscribe: (() => void) | undefined;
	let activeListener: WatchListener<T> | undefined;
	let lastDelivered: T = initialValue;
	let inFlight = false;
	let hasPending = false;
	let pendingValue!: T;
	let pendingOps: readonly Op[] | undefined;

	let resolveClosed!: () => void;
	const closed = new Promise<void>((resolve) => {
		resolveClosed = resolve;
	});

	// 终止监听：退订底层源、清空待派发缓冲，并 resolve `closed`。
	const stop = (): void => {
		if (stopped) return;
		stopped = true;
		hasPending = false;
		pendingOps = undefined;
		if (unsubscribe) {
			unsubscribe();
			unsubscribe = undefined;
		}
		ctx.abortSignal?.removeEventListener("abort", stop);
		resolveClosed();
	};

	if (ctx.abortSignal) {
		if (ctx.abortSignal.aborted) stop();
		else ctx.abortSignal.addEventListener("abort", stop, { once: true });
	}

	// 按异步微任务有序派发一帧；若派发期间又收到新提交，结束后再以 diffValues 折叠投递。
	const flush = (): void => {
		if (stopped || inFlight || !hasPending || !activeListener) return;

		inFlight = true;
		const nextValue = pendingValue;
		const ops = pendingOps ?? diffValues(lastDelivered as JsonValue, nextValue as JsonValue);
		hasPending = false;
		pendingOps = undefined;

		if (ops.length === 0) {
			lastDelivered = nextValue;
			inFlight = false;
			if (!stopped && hasPending) queueMicrotask(flush);
			return;
		}

		lastDelivered = nextValue;
		const listener = activeListener;
		void Promise.resolve()
			.then(() => listener({ kind: "value", value: nextValue, ops }))
			.catch(async (error) => {
				if (stopped) return;
				try {
					await listener({ kind: "failed", error });
				} finally {
					stop();
				}
			})
			.finally(() => {
				inFlight = false;
				if (!stopped && hasPending) queueMicrotask(flush);
			});
	};

	// 接收底层变更：若已有待派发帧或正在派发中，直接覆盖为最新值并丢弃旧 ops 以触发折叠。
	const enqueue = (value: T, ops?: readonly Op[]): void => {
		if (stopped) return;
		if (inFlight || hasPending) {
			pendingValue = value;
			pendingOps = undefined;
			hasPending = true;
			return;
		}
		pendingValue = value;
		pendingOps = ops;
		hasPending = true;
		queueMicrotask(flush);
	};

	return {
		value: initialValue,
		start(listener: WatchListener<T>): void {
			if (stopped || started) return;
			started = true;
			activeListener = listener;
			unsubscribe = source.subscribe((next, ops) => {
				enqueue(next, ops);
			});
			// 若在 `watch()` 到 `start()` 之间状态已变化，立即补发一次折叠帧。
			const current = source.getValue();
			if (!Object.is(current, initialValue)) {
				enqueue(current);
			}
		},
		stop,
		closed,
	};
}

/**
 * 将一个固定不变的值包装为只读 `Watchable<T>`。
 *
 * 常量永远不会变化，因此其 `watch(ctx)` 只需保留初始值并响应取消/停止信号即可。
 */
export function constant<T>(value: T): Watchable<T> {
	return {
		get value(): T {
			return value;
		},
		async watch(ctx: Context): Promise<WatchHandle<T>> {
			let stopped = false;
			let resolveClosed!: () => void;
			const closed = new Promise<void>((resolve) => {
				resolveClosed = resolve;
			});

			const stop = (): void => {
				if (stopped) return;
				stopped = true;
				resolveClosed();
			};

			if (ctx.abortSignal) {
				if (ctx.abortSignal.aborted) stop();
				else ctx.abortSignal.addEventListener("abort", stop, { once: true });
			}

			return {
				value,
				start() {},
				stop,
				closed,
			};
		},
	};
}

/**
 * 按元素对象引用缓存数组映射结果（基于 `WeakMap`）。
 *
 * 配合 `11.2` 的结构共享，当数组追加新元素时，旧元素保持原对象引用（`===`），
 * 因此 `mapShared(fn)` 只会对新增或变化的元素执行 `fn`，不会全量重算。
 */
export function mapShared<T extends object, R>(fn: (item: T) => R): (items: readonly T[]) => R[] {
	const cache = new WeakMap<T, R>();
	return (items) =>
		items.map((item) => {
			if (cache.has(item)) return cache.get(item) as R;
			const result = fn(item);
			cache.set(item, result);
			return result;
		});
}

/**
 * 从多个上游 `Watchable` 派生只读计算视图（惰性求值 + 变更差分）。
 *
 * 复杂类型说明：`{ [K in keyof S]: S[K] extends Watchable<infer V> ? V : never }` 是元组映射类型，
 * 用于把 `[Watchable<A>, Watchable<B>]` 精确展开为 `compute` 回调的参数 `[A, B]`。
 */
export function createDerivedWatchable<S extends readonly Watchable<unknown>[], R>(
	sources: S,
	compute: (
		values: {
			[K in keyof S]: S[K] extends Watchable<infer V> ? V : never;
		},
	) => R,
): Watchable<R> {
	type SourceValues = {
		[K in keyof S]: S[K] extends Watchable<infer V> ? V : never;
	};

	let dirty = true;
	let hasValue = false;
	let cached!: R;
	const listeners = new Set<InternalChangeListener<R>>();

	const evaluate = (): R => compute(sources.map((s) => s.value) as SourceValues);

	// 仅在脏标记为真或尚未求值时重新计算，其余时刻直接返回缓存结果。
	const ensureCurrent = (): R => {
		if (dirty || !hasValue) {
			cached = evaluate();
			hasValue = true;
			dirty = false;
		}
		return cached;
	};

	// 上游变更时：无监听者仅置脏标记；有监听者则重算并与旧值差分后推送给下游。
	const onUpstreamChange = (): void => {
		if (listeners.size === 0) {
			dirty = true;
			return;
		}
		const prev = cached;
		const next = evaluate();
		cached = next;
		hasValue = true;
		dirty = false;
		const ops = diffValues(prev as JsonValue, next as JsonValue);
		if (ops.length === 0) return;
		for (const listener of Array.from(listeners)) {
			listener(next, ops);
		}
	};

	for (const source of sources) {
		source._subscribe?.(onUpstreamChange);
	}

	const subscribe = (listener: InternalChangeListener<R>): (() => void) => {
		// 注册首个下游监听前先建立当前基线值，确保下次上游变更能算出准确 ops。
		ensureCurrent();
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};

	return {
		get value(): R {
			return ensureCurrent();
		},
		async watch(ctx: Context): Promise<WatchHandle<R>> {
			ensureCurrent();
			return createWatchHandle({ getValue: ensureCurrent, subscribe }, ctx);
		},
		_subscribe: subscribe,
	};
}

// 供 TypeScript 校验内部类型导出。
export type { JsonValue };
