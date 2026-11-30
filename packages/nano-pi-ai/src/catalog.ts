import { DEEPSEEK_MODELS } from "./providers/deepseek.models.ts";
import { OPENAI_MODELS } from "./providers/openai.models.ts";

/**
 * 按服务商聚合的内置只读模型目录，所有静态类型推导都以这份对象为唯一数据源。
 * 末尾的 `as const` 固定外层属性为只读字面量，防止键名被拓宽成普通 string。
 * 与官方 pi-ai 的差异：官方的 `MODELS` 聚合了数十家服务商并由脚本生成，这里手动聚合课程用到的两家。
 */
export const BUILTIN_MODELS = {
	deepseek: DEEPSEEK_MODELS,
	openai: OPENAI_MODELS,
} as const;

/**
 * 内置模型目录支持的服务商 ID 联合类型。
 * 原理拆解：`typeof BUILTIN_MODELS` 先拿到对象的类型，`keyof` 再取出它的顶层键名联合。
 * 展开结果：`"deepseek" | "openai"`。
 */
export type BuiltinProvider = keyof typeof BUILTIN_MODELS;

/**
 * 指定内置服务商下的所有合法模型 ID 联合类型。
 * 原理拆解：`(typeof BUILTIN_MODELS)[TProvider]` 是索引访问类型，取出该服务商的目录类型；
 * 再用 `keyof ... & string` 过滤掉可能的 symbol/number 键，只保留字符串模型 ID。
 * 展开示例：`BuiltinModelId<"openai">` → `"gpt-4o-mini" | "gpt-5" | "gpt-5-mini"`。
 */
export type BuiltinModelId<TProvider extends BuiltinProvider> =
	keyof (typeof BUILTIN_MODELS)[TProvider] & string;

/**
 * 形如 `"openai/gpt-5-mini"` 的合法内置模型引用联合类型（用于 CLI 或配置字符串）。
 * 原理拆解：
 * 1. 先用映射类型 `{ [TProvider in BuiltinProvider]: ... }` 为每个服务商各自拼出模板字面量联合；
 * 2. 再在末尾用 `[BuiltinProvider]` 索引取值，把所有服务商的结果合并成一个扁平联合。
 * 展开结果：`"deepseek/deepseek-flash" | "deepseek/deepseek-reasoner" | "openai/gpt-4o-mini" | "openai/gpt-5" | "openai/gpt-5-mini"`。
 * 与官方 pi-ai 的差异：这是课程新增的便捷类型，用来直观演示映射类型与模板字面量类型的组合用法。
 */
export type BuiltinModelRef = {
	[TProvider in BuiltinProvider]: `${TProvider}/${BuiltinModelId<TProvider>}`;
}[BuiltinProvider];

/**
 * 条件类型：根据 `"provider/modelId"` 字符串字面量反推出对应的精确模型对象类型。
 * 原理拆解：
 * - `TRef extends `${infer TProvider extends BuiltinProvider}/${infer TModelId}`` 按第一个斜杠把字符串拆成两段，
 *   并把前半段直接约束为合法的 `BuiltinProvider`；
 * - 再检查 `TModelId` 属于该服务商的 `BuiltinModelId<TProvider>`，命中后用索引访问取出精确的 `Model<TApi>`。
 * 展开示例：`BuiltinModelForRef<"openai/gpt-5-mini">` → `Model<"openai-responses"> & { readonly id: "gpt-5-mini"; readonly provider: "openai" }`。
 */
export type BuiltinModelForRef<TRef extends BuiltinModelRef> =
	TRef extends `${infer TProvider extends BuiltinProvider}/${infer TModelId}`
		? TModelId extends BuiltinModelId<TProvider>
			? (typeof BUILTIN_MODELS)[TProvider][TModelId]
			: never
		: never;

/**
 * 按内置服务商和模型 ID 获取静态目录中的模型定义。
 * 两个泛型参数形成联动：一旦传入 `provider`，第二个参数 `modelId` 就会被限制为该服务商下存在的模型 ID。
 * @param provider 内置服务商 ID。
 * @param modelId 该服务商下的模型 ID。
 * @returns 带精确协议与服务商类型的模型定义对象。
 */
export function getBuiltinModel<
	TProvider extends BuiltinProvider,
	TModelId extends BuiltinModelId<TProvider>,
>(provider: TProvider, modelId: TModelId): (typeof BUILTIN_MODELS)[TProvider][TModelId] {
	// 因为 TProvider 和 TModelId 已在编译期锁定，运行时直接做两层属性索引即可。
	return BUILTIN_MODELS[provider][modelId];
}

/**
 * 列出指定内置服务商的全部模型定义，可直接传给 `createProvider({ models })`。
 * @param provider 内置服务商 ID。
 * @returns 该服务商下的只读模型数组。
 */
export function getBuiltinModels<TProvider extends BuiltinProvider>(
	provider: TProvider,
): readonly (typeof BUILTIN_MODELS)[TProvider][BuiltinModelId<TProvider>][] {
	// Object.values() 的标准返回类型是 any[]，这里断言回当前服务商对应的模型数组类型。
	return Object.values(
		BUILTIN_MODELS[provider],
	) as (typeof BUILTIN_MODELS)[TProvider][BuiltinModelId<TProvider>][];
}

/**
 * 按 `"provider/modelId"` 形式的引用字符串查找内置模型。
 * @param ref 合法的内置模型引用，例如 `"openai/gpt-5-mini"`。
 * @returns 与 ref 精确对应的模型定义对象。
 */
export function getBuiltinModelByRef<TRef extends BuiltinModelRef>(
	ref: TRef,
): BuiltinModelForRef<TRef> {
	// 按第一个斜杠拆分出服务商 ID 和模型 ID（模型 ID 本身可能含斜杠，所以不能用 split("/")）。
	const slashIndex = ref.indexOf("/");
	const provider = ref.slice(0, slashIndex) as BuiltinProvider;
	const modelId = ref.slice(slashIndex + 1);

	// 取出该服务商的目录字典并做运行时存在性检查，防止被绕过类型检查的外部字符串触发 undefined。
	const models: Record<string, unknown> = BUILTIN_MODELS[provider];
	const model = models[modelId];
	if (!model) {
		throw new Error(`内置目录中找不到模型引用：${ref}。`);
	}
	return model as BuiltinModelForRef<TRef>;
}
