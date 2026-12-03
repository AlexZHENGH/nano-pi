import { existsSync, readFileSync } from "node:fs";
// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
import { join } from "node:path";

/** 上下文压缩配置项（与官方 `pi-coding-agent` 字段名对齐）。 */
export type CompactionSettings = {
	enabled?: boolean;
	reserveTokens?: number;
	keepRecentTokens?: number;
};

/**
 * `nano-pi-coding-agent` 的两层合并配置结构。
 * 与官方 `pi-coding-agent` 的差异：省略了主题、快捷键、包管理与 `modelOverrides` 等外围字段。
 */
export type CodingSettings = {
	defaultThinkingLevel?: string;
	compaction?: CompactionSettings;
	[key: string]: unknown;
};

/** 默认压缩参数（与官方默认值一致）。 */
export const DEFAULT_COMPACTION_SETTINGS: Required<CompactionSettings> = {
	enabled: true,
	reserveTokens: 16384,
	keepRecentTokens: 20000,
};

/** 判断值是否为可递归合并的普通对象（排除 `null` 与数组）。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 递归合并两层配置对象：`override` 中的同名字段覆盖 `base`，嵌套普通对象做深度合并。 */
export function deepMergeSettings(
	base: Record<string, unknown>,
	override: Record<string, unknown>,
): Record<string, unknown> {
	const result: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(override)) {
		if (value === undefined) continue;
		const existing = result[key];
		if (isPlainObject(existing) && isPlainObject(value)) {
			result[key] = deepMergeSettings(existing, value);
		} else {
			result[key] = value;
		}
	}
	return result;
}

/** 从磁盘读取可选 JSON 配置文件；文件不存在时返回空对象。 */
export function readOptionalJsonFile(filePath: string): Record<string, unknown> {
	if (!existsSync(filePath)) {
		return {};
	}
	const raw = readFileSync(filePath, "utf8").trim();
	if (!raw) {
		return {};
	}
	const parsed: unknown = JSON.parse(raw);
	if (!isPlainObject(parsed)) {
		throw new Error(`配置文件必须是 JSON 对象：${filePath}`);
	}
	return parsed;
}

/**
 * 两层配置管理器：合并用户全局配置（`agentDir/settings.json`）与项目配置（`cwd/.pi/settings.json`），
 * 项目级同名字段优先于用户级，嵌套对象（如 `compaction`）按字段深度合并。
 */
export class SettingsManager {
	private readonly settings: CodingSettings;

	private constructor(settings: CodingSettings) {
		this.settings = settings;
	}

	/** 从磁盘读取用户级与项目级 `settings.json` 并按“项目覆盖用户”规则深度合并。 */
	static create(
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		cwd: string,
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		agentDir: string,
	): SettingsManager {
		// 1. 分别调用 readOptionalJsonFile(join(agentDir, "settings.json")) 读取用户配置、
		//    readOptionalJsonFile(join(cwd, ".pi", "settings.json")) 读取项目配置；
		// 2. 用 deepMergeSettings(userSettings, projectSettings) 深度合并并返回 new SettingsManager(merged)。
		// TODO: 实现用户级与项目级 settings.json 的两层深度合并
		return new SettingsManager({});
	}

	/** 创建纯内存配置实例（常用于单元测试与无状态脚本）。 */
	static inMemory(initial: CodingSettings = {}): SettingsManager {
		return new SettingsManager(deepMergeSettings({}, initial));
	}

	/** 返回当前生效的完整配置快照。 */
	getSettings(): CodingSettings {
		return this.settings;
	}

	/** 返回合并默认值后的压缩配置。 */
	getCompactionSettings(): Required<CompactionSettings> {
		return {
			enabled: this.settings.compaction?.enabled ?? DEFAULT_COMPACTION_SETTINGS.enabled,
			reserveTokens:
				this.settings.compaction?.reserveTokens ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens,
			keepRecentTokens:
				this.settings.compaction?.keepRecentTokens ?? DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
		};
	}
}
