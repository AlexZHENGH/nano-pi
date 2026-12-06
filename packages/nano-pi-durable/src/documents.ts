import type { JsonValue } from "nano-chord/delta";
import type { DocDefinition, DocForkMode, DocHistoryMode, DocScope } from "./types.ts";

/** 创建持久化文档定义时的配置选项。 */
export type DefineDocOptions<TValue extends JsonValue> = {
	readonly scope: DocScope;
	readonly history?: DocHistoryMode;
	readonly fork?: DocForkMode;
	readonly initial: () => TValue;
};

/**
 * 定义一种类型化的持久化文档。
 *
 * 复用 `nano-chord/delta` 进行差分与不可变更新，但把文档存储和版本索引纳入 `Session` 提交线，
 * 从而保证文档、对话条目与任务状态在同一事务内原子生效。
 *
 * 与官方差异：省略了 `defineDocFamily`（多实例文档家族）与检查点压缩策略，聚焦教学所需的单文档定义。
 *
 * @param name 文档名称（如 `"trip.plan"`、`"pi.live"`）。
 * @param options 作用域、历史模式、分叉继承策略与初始值工厂。
 */
export function defineDoc<TValue extends JsonValue>(
	name: string,
	options: DefineDocOptions<TValue>,
): DocDefinition<TValue> {
	const history = options.history ?? "latest";
	const fork = options.fork ?? "empty";

	// `fork: "asOf"` 要求按历史提交点读取父对话快照，因此依赖 `rewindable` 历史记录。
	if (fork === "asOf" && history !== "rewindable") {
		throw new Error(`文档 "${name}" 启用 fork: "asOf" 时必须同时配置 history: "rewindable"。`);
	}

	return {
		name,
		scope: options.scope,
		history,
		fork,
		initial: options.initial,
	};
}

/** 构造文档版本索引的内部复合键，使用 NUL 字符分隔避免名称冲突。 */
export function docStorageKey(docName: string, scopeKey: string): string {
	return `${docName}\0${scopeKey}`;
}
