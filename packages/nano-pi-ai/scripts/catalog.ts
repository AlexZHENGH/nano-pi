import type { Api, Model } from "../src/types.ts";

/**
 * 生成目录时为每个目标服务商指定的协议与根地址。
 * models.dev 的原始数据只记录模型规格，不包含 nano-pi-ai 的协议名和根地址，因此由这份配置补齐。
 */
export type CatalogProviderConfig = {
	id: string;
	api: Api;
	baseUrl: string;
};

/**
 * 写入目录 JSON 的单条模型记录。
 * 类型拆解：Pick<Model, ...> 先从 Model 中挑出这 7 个字段，再套一层 Required<...> 把原本可选的
 * name / contextWindow / maxTokens 变成必填，确保生成的目录条目不会缺规格信息。
 * 与官方 pi-ai 的差异：官方目录还会记录价格（cost）、多模态输入（input）和思考配置，这里先保留最小可用集。
 */
export type CatalogModel = Required<
	Pick<Model, "id" | "name" | "api" | "provider" | "baseUrl" | "contextWindow" | "maxTokens">
>;

/**
 * 按服务商 ID 分组的模型目录映射。
 * 外层键是服务商 ID（如 "openai"），内层键是模型 ID（如 "gpt-5-mini"），值是清洗后的 CatalogModel。
 * 与官方 pi-ai 的差异：官方在服务商下还多按协议名分了一层目录组，这里直接扁平映射到模型 ID 便于阅读。
 */
export type ProviderCatalogMap = Record<string, Record<string, CatalogModel>>;

/** 当前内置目录收录的服务商配置列表。 */
export const CATALOG_PROVIDERS: readonly CatalogProviderConfig[] = [
	{
		id: "deepseek",
		api: "openai-completions",
		baseUrl: "https://api.deepseek.com/v1",
	},
	{
		id: "openai",
		api: "openai-responses",
		baseUrl: "https://api.openai.com/v1",
	},
];

/**
 * 从 models.dev 原始 JSON 中提取目标 provider 的模型目录。
 * @param rawData 解析自 models.dev/api.json 或离线快照的原始对象。
 * @param targets 需要收录的 provider 配置列表。
 * @returns 按 provider ID 和模型 ID 字典序排列的目录映射。
 */
export function buildProviderCatalogs(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	rawData: unknown,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	targets: readonly CatalogProviderConfig[] = CATALOG_PROVIDERS,
): ProviderCatalogMap {
	// 只提取 targets 中指定的 provider，跳过缺字段的脏条目，并按模型 ID 字典序排序以保证产物稳定。
	// TODO: 校验 rawData 结构、清洗每个模型条目并按模型 ID 排序返回。
	throw new Error("请先在 packages/nano-pi-ai/scripts/catalog.ts 中完成 buildProviderCatalogs()。");
}

/**
 * 把按 provider 划分的模型目录写入目标目录，每个 provider 单独生成一个 JSON 文件。
 * @param catalogs buildProviderCatalogs() 生成的目录映射。
 * @param outputDir 输出目录的绝对路径。
 * @returns 写入的 JSON 文件路径列表（按 provider ID 排序）。
 */
export function writeProviderCatalogs(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	catalogs: ProviderCatalogMap,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	outputDir: string,
): string[] {
	// 用 Tab 缩进并保留末尾换行，使生成出的 JSON 直接通过 Biome 格式检查。
	// TODO: 创建输出目录并把每个 provider 的目录写入 <provider>.json。
	throw new Error("请先在 packages/nano-pi-ai/scripts/catalog.ts 中完成 writeProviderCatalogs()。");
}
