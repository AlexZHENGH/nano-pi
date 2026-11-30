import type { Api, Model } from "../types.ts";

/**
 * 映射类型：把导入的静态 JSON 对象转换成带精确字面量类型的只读目录。
 * 原理拆解：
 * - `keyof TRaw & string` 取出 JSON 顶层的所有字符串键名（如 "gpt-4o-mini" | "gpt-5" | "gpt-5-mini"）；
 * - `readonly [TId in ...]` 逐个保留这些键名，并把每个值收窄为精确的 `Model<TApi>`（同时锁定 `id` 与 `provider` 为字面量）。
 * 为什么需要它：TS 导入 JSON 时外层键名会保留字面量，但内部字符串值（如 `api: "openai-responses"`）会被拓宽成普通 `string`。
 * 与官方 pi-ai 的差异：官方的 `ChatModelCatalog` 还支持从按协议分组的嵌套 JSON 中用模板字面量拆出 `chat:` / `image:` / `classifier:` 前缀，
 * 这里因为每个 JSON 已是扁平的聊天模型字典，直接映射一层键名即可。
 */
export type ProviderModelCatalog<
	TRaw extends Record<string, object>,
	TProvider extends string,
	TApi extends Api,
> = {
	readonly [TId in keyof TRaw & string]: Model<TApi> & {
		readonly id: TId;
		readonly provider: TProvider;
	};
};

/**
 * 为通过 `with { type: "json" }` 导入的静态目录附上精确的只读类型视图。
 * 泛型参数前的 `const` 修饰符告诉 TypeScript 把传入的字符串字面量（如 "openai"）保留为精确字面量，而不拓宽成 string。
 * 运行时不做拷贝，直接返回原对象。
 * @param _provider 服务商标识，仅用于推导返回类型。
 * @param _api 该服务商目录采用的协议标识，仅用于推导返回类型。
 * @param raw 通过 with { type: "json" } 导入的原始目录对象。
 * @returns 带精确模型 ID 和协议类型的只读目录对象。
 */
export function defineProviderCatalog<
	const TProvider extends string,
	const TApi extends Api,
	const TRaw extends Record<string, object>,
>(_provider: TProvider, _api: TApi, raw: TRaw): ProviderModelCatalog<TRaw, TProvider, TApi> {
	// 运行时数据已经在生成脚本中清洗完毕，这里只把编译期视图收窄为精确目录类型。
	return raw as unknown as ProviderModelCatalog<TRaw, TProvider, TApi>;
}
