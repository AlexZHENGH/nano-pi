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
export function createWatchHandle<T>(
	source: WatchSource<T>,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	ctx: Context,
): WatchHandle<T> {
	// TODO: 实现有序异步派发、慢监听器背压折叠与上下文取消生命周期。
	void diffValues;
	let resolveClosed!: () => void;
	const closed = new Promise<void>((resolve) => {
		resolveClosed = resolve;
	});
	return {
		value: source.getValue(),
		start() {},
		stop() {
			resolveClosed();
		},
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
	// TODO: 用 `WeakMap<T, R>` 实现按对象引用记忆化的数组映射。
	return (items) => items.map(fn);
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
	// TODO: 实现惰性脏标记（dirty）、按需重算以及上游变更时计算 `diffValues()` 并通知下游监听者。
	void diffValues;
	const readCurrent = (): R =>
		compute(
			sources.map((s) => s.value) as {
				[K in keyof S]: S[K] extends Watchable<infer V> ? V : never;
			},
		);

	return {
		get value(): R {
			return readCurrent();
		},
		async watch(ctx: Context): Promise<WatchHandle<R>> {
			return createWatchHandle(
				{
					getValue: readCurrent,
					subscribe: () => () => {},
				},
				ctx,
			);
		},
	};
}

// 供 TypeScript 校验内部类型导出。
export type { JsonValue };
