import { DEEPSEEK_MODELS } from "./providers/deepseek.models.ts";
import { OPENAI_MODELS } from "./providers/openai.models.ts";
import type { Model } from "./types.ts";

/** 按服务商聚合的内置只读模型目录，所有静态推导都以这份对象为唯一数据源。 */
export const BUILTIN_MODELS = {
	deepseek: DEEPSEEK_MODELS,
	openai: OPENAI_MODELS,
} as const;

// TODO: 用 keyof typeof BUILTIN_MODELS 推导出内置服务商 ID 联合类型。
export type BuiltinProvider = string;

// TODO: 结合泛型参数 TProvider extends BuiltinProvider 推导出对应服务商下的模型 ID 联合类型。
// biome-ignore lint/correctness/noUnusedVariables: 完成 TODO 后删除这一行
export type BuiltinModelId<TProvider extends BuiltinProvider> = string;

// TODO: 用映射类型与模板字面量类型生成形如 "openai/gpt-5-mini" 的合法模型引用联合类型。
export type BuiltinModelRef = string;

/**
 * 按内置服务商和模型 ID 获取静态目录中的模型定义。
 * @param provider 内置服务商 ID。
 * @param modelId 该服务商下的模型 ID。
 * @returns 对应的模型定义对象。
 */
export function getBuiltinModel<
	TProvider extends BuiltinProvider,
	TModelId extends BuiltinModelId<TProvider>,
>(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	provider: TProvider,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	modelId: TModelId,
): Model {
	// 返回类型应随 provider 和 modelId 精确收窄为 (typeof BUILTIN_MODELS)[TProvider][TModelId]。
	// TODO: 更新返回类型并从 BUILTIN_MODELS 返回对应模型。
	throw new Error("请先在 nano-pi-ai 中完成 getBuiltinModel()。");
}

/**
 * 列出指定内置服务商的全部模型定义，可直接传给 createProvider({ models })。
 * @param provider 内置服务商 ID。
 * @returns 该服务商下的只读模型数组。
 */
export function getBuiltinModels<TProvider extends BuiltinProvider>(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	provider: TProvider,
): readonly Model[] {
	// TODO: 返回 BUILTIN_MODELS[provider] 中的全部模型数组。
	throw new Error("请先在 nano-pi-ai 中完成 getBuiltinModels()。");
}

/**
 * 按 "provider/modelId" 形式的引用字符串查找内置模型。
 * @param ref 合法的内置模型引用，例如 "openai/gpt-5-mini"。
 * @returns 对应的模型定义对象。
 */
export function getBuiltinModelByRef(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	ref: BuiltinModelRef,
): Model {
	// 按第一个斜杠拆分出 provider 和 modelId，再从内置目录取出对应模型。
	// TODO: 解析 ref 并返回对应的内置模型。
	throw new Error("请先在 nano-pi-ai 中完成 getBuiltinModelByRef()。");
}
