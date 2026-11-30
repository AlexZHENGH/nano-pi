import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/** 运行时类型守卫：判断未知值是否为非空普通对象（排除 null 和数组）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 运行时类型守卫：判断未知值是否为大于 0 的有限数字，用来过滤非法上下文/输出上限。 */
function isPositiveNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * 尝试把 models.dev 的单条模型对象清洗为 CatalogModel。
 * 外部数据源偶有缺字段或类型不符的脏条目，校验不通过时返回 undefined 由调用方跳过。
 */
function normalizeModel(
	rawModel: unknown,
	target: CatalogProviderConfig,
): CatalogModel | undefined {
	if (!isRecord(rawModel)) return undefined;

	// 逐项校验必需字段，确保所有外部 unknown 值在进入 CatalogModel 前都已完成运行时检查。
	const { id, name, limit } = rawModel;
	if (typeof id !== "string" || id.trim().length === 0) return undefined;
	if (typeof name !== "string" || name.trim().length === 0) return undefined;
	if (!isRecord(limit)) return undefined;
	if (!isPositiveNumber(limit.context) || !isPositiveNumber(limit.output)) {
		return undefined;
	}

	// 合并服务商级别的协议与根地址，并把 limit 映射为库内统一的规格字段名。
	return {
		id,
		name,
		api: target.api,
		provider: target.id,
		baseUrl: target.baseUrl,
		contextWindow: limit.context,
		maxTokens: limit.output,
	};
}

/**
 * 从 models.dev 原始 JSON 中提取目标 provider 的模型目录。
 * @param rawData 解析自 models.dev/api.json 或离线快照的原始对象。
 * @param targets 需要收录的 provider 配置列表。
 * @returns 按 provider ID 和模型 ID 字典序排列的目录映射。
 */
export function buildProviderCatalogs(
	rawData: unknown,
	targets: readonly CatalogProviderConfig[] = CATALOG_PROVIDERS,
): ProviderCatalogMap {
	// 只提取 targets 中指定的 provider，跳过缺字段的脏条目，并按模型 ID 字典序排序以保证产物稳定。
	if (!isRecord(rawData)) {
		throw new Error("models.dev 源数据必须是 JSON 对象。");
	}

	const catalogs: ProviderCatalogMap = {};
	// 先按 provider ID 排序，避免目标数组顺序变化影响外层键顺序。
	const sortedTargets = [...targets].sort((a, b) => a.id.localeCompare(b.id));

	for (const target of sortedTargets) {
		const rawProvider = rawData[target.id];
		const rawModels = isRecord(rawProvider) ? rawProvider.models : undefined;
		const entries: [string, CatalogModel][] = [];

		// 逐条清洗当前服务商下的模型，跳过不合法的脏数据。
		if (isRecord(rawModels)) {
			for (const candidate of Object.values(rawModels)) {
				const model = normalizeModel(candidate, target);
				if (model) {
					entries.push([model.id, model]);
				}
			}
		}

		// 按模型 ID 字典序固定键顺序，保证同一份输入每次生成的 JSON 字节级一致。
		entries.sort(([idA], [idB]) => (idA < idB ? -1 : idA > idB ? 1 : 0));
		catalogs[target.id] = Object.fromEntries(entries);
	}

	return catalogs;
}

/**
 * 把按 provider 划分的模型目录写入目标目录，每个 provider 单独生成一个 JSON 文件。
 * @param catalogs buildProviderCatalogs() 生成的目录映射。
 * @param outputDir 输出目录的绝对路径。
 * @returns 写入的 JSON 文件路径列表（按 provider ID 排序）。
 */
export function writeProviderCatalogs(catalogs: ProviderCatalogMap, outputDir: string): string[] {
	// 用 Tab 缩进并保留末尾换行，使生成出的 JSON 直接通过 Biome 格式检查。
	mkdirSync(outputDir, { recursive: true });
	const writtenFiles: string[] = [];

	// 按 provider ID 字典序依次写入 <provider>.json，保持返回值和产物顺序稳定。
	for (const providerId of Object.keys(catalogs).sort()) {
		const filePath = join(outputDir, `${providerId}.json`);
		const content = `${JSON.stringify(catalogs[providerId], null, "\t")}\n`;
		writeFileSync(filePath, content, "utf8");
		writtenFiles.push(filePath);
	}

	return writtenFiles;
}
