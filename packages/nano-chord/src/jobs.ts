import type { Schema, Static } from "nano-pi-schema";
import { BACKGROUND_CONTEXT, type Context, withCancel } from "./context.ts";
import type { JsonValue } from "./delta.ts";
import {
	createSingletonDocument,
	type SingletonDocumentDef,
	type SingletonDocumentHandle,
	type TxContext,
} from "./documents.ts";
import { ChordError } from "./errors.ts";

/**
 * 支持上下文取消的异步延时函数。
 *
 * 若等待期间 `ctx.abortSignal` 触发中断，会立即清理定时器并 reject，
 * 供作业的 `run()` 在被 `abort()` 中止时第一时间退出循环。
 */
export function sleep(ms: number, ctx?: Context): Promise<void> {
	const signal = ctx?.abortSignal;
	if (signal?.aborted) {
		return Promise.reject(new ChordError("canceled", "操作已取消"));
	}

	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);

		const onAbort = (): void => {
			clearTimeout(timer);
			reject(new ChordError("canceled", "操作已取消"));
		};

		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/** 作业（`Job`）定义描述符。 */
export type JobDef<
	TArgs extends Schema = Schema,
	TResult extends Schema = Schema,
	TState extends Schema = Schema,
> = {
	readonly kind: "job";
	readonly name: string;
	readonly version: number;
	readonly args: TArgs;
	readonly result: TResult;
	readonly state: SingletonDocumentDef<TState>;
	readonly concurrency?: number;
};

/** 作业 `run()` 阶段拿到的执行上下文：包含取消信号与本作业专属的运行态文档 `state`。 */
export type JobRunContext<TState extends JsonValue> = Context & {
	readonly state: SingletonDocumentHandle<TState>;
};

/** 作业 `finish()` 阶段收到的终态结果联合类型。 */
export type JobOutcome<TArgs, TResult, TState> =
	| {
			readonly kind: "done";
			readonly args: TArgs;
			readonly result: TResult;
			readonly state: TState;
	  }
	| {
			readonly kind: "aborted";
			readonly args: TArgs;
			readonly state: TState;
	  }
	| {
			readonly kind: "failed";
			readonly args: TArgs;
			readonly error: unknown;
			readonly state: TState;
	  };

/** 传给 `self.job(def, handlers)` 的作业处理回调。 */
export type JobHandlers<TArgs, TResult, TState extends JsonValue> = {
	/** 在事务之外执行耗时或带外部副作用的核心逻辑。 */
	run(args: TArgs, ctx: JobRunContext<TState>): Promise<TResult>;
	/** 在 `run()` 结束（正常/中止/失败）后于 `self.tx()` 事务内执行收尾写入。 */
	finish?(outcome: JobOutcome<TArgs, TResult, TState>, tx: TxContext): Promise<void>;
};

/** 对象持有的作业运行时句柄：支持幂等启动与按 ID 中止。 */
export type JobHandle<TArgs> = {
	start(
		args: TArgs,
		ctx: Context,
		options?: { readonly key?: string },
	): Promise<{ readonly id: string }>;
	abort(id: string, ctx: Context): Promise<void>;
};

/** 声明一个由宿主异步托管的作业（`start` → `run` → `finish`）。 */
export function defineJob<TArgs extends Schema, TResult extends Schema, TState extends Schema>(
	name: string,
	spec: {
		version: number;
		args: TArgs;
		result: TResult;
		state: SingletonDocumentDef<TState>;
		concurrency?: number;
	},
): JobDef<TArgs, TResult, TState> {
	return {
		kind: "job",
		name,
		version: spec.version,
		args: spec.args,
		result: spec.result,
		state: spec.state,
		concurrency: spec.concurrency,
	};
}

/**
 * 创建作业的运行时句柄。
 *
 * 行为要求：
 * 1. `start(args, ctx, { key })`：
 *    - 若指定了 `key` 且该键已对应一条登记过的作业 ID，直接幂等返回 `{ id }`，不重复启动；
 *    - 若配置了 `def.concurrency` 且当前运行中作业数已达上限，抛出 `ChordError("busy", ...)`；
 *    - 否则分配唯一 `id`、为本次作业创建独立的 `state` 文档句柄与取消控制器，
 *      登记并发计数并在后台异步执行 `run(args, jobCtx)` 后立即返回 `{ id }`；
 * 2. `abort(id)`：标记该作业为已中止并触发对应的取消信号；
 * 3. `run()` 结束后（无论成功、被 `abort` 还是抛错）：
 *    - 构造对应 `kind`（`"done"` / `"aborted"` / `"failed"`）的 `outcome`，附带最新的 `state.value`；
 *    - 若提供 `handlers.finish`，在 `runTx` 原子事务中调用 `finish(outcome, tx)`；
 *    - 最终递减运行中计数并清理活跃句柄表。
 */
export function createJobHandle<
	TArgs extends Schema,
	TResult extends Schema,
	TState extends Schema,
>(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	def: JobDef<TArgs, TResult, TState>,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	handlers: JobHandlers<Static<TArgs>, Static<TResult>, Static<TState> & JsonValue>,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	runTx: <R>(fn: (tx: TxContext) => Promise<R>, ctx: Context) => Promise<R>,
): JobHandle<Static<TArgs>> {
	// TODO: 实现幂等 key 去重、concurrency 并发限制、后台 run 执行、abort 中断与 finish 事务收尾。
	void BACKGROUND_CONTEXT;
	void withCancel;
	void createSingletonDocument;
	void ChordError;
	return {
		async start() {
			throw new Error("尚未实现 createJobHandle()");
		},
		async abort() {
			throw new Error("尚未实现 createJobHandle()");
		},
	};
}
