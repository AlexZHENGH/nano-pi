import type { TaskDefinition } from "./types.ts";

/** 创建持久化任务定义时的配置选项。 */
export type DefineTaskOptions<TInput, TState, TOutput, THooks extends object = object> = {
	readonly initialPhase: string;
	readonly initialState?: (input: TInput) => TState;
	readonly phases: TaskDefinition<TInput, TState, TOutput, THooks>["phases"];
};

/**
 * 定义一种类型化的持久化阶段状态机任务。
 *
 * 每个阶段在事务外执行异步工作，通过 `runtime.commit()` 原子写入副作用，再返回显式迁移指令推进状态机；
 * 可选第四个泛型 `THooks` 在编译期声明该任务暴露给扩展的钩子签名，供 `hook(Task, handlers)` 自动推导。
 */
export function defineTask<
	TInput = unknown,
	TState = unknown,
	TOutput = unknown,
	THooks extends object = object,
>(
	kind: string,
	options: DefineTaskOptions<TInput, TState, TOutput, THooks>,
): TaskDefinition<TInput, TState, TOutput, THooks> {
	if (typeof kind !== "string" || kind.length === 0) {
		throw new TypeError("Task kind must be a non-empty string");
	}
	if (!options.phases[options.initialPhase]) {
		throw new Error(`任务 "${kind}" 的初始阶段 "${options.initialPhase}" 未在 phases 中定义。`);
	}
	return {
		kind,
		initialPhase: options.initialPhase,
		initialState: options.initialState ?? (() => null as unknown as TState),
		phases: options.phases,
	};
}
