import { defineProviderCatalog } from "./catalog-types.ts";
import rawModels from "./data/deepseek.json" with { type: "json" };

/** DeepSeek 内置模型目录，键名与协议类型直接从 deepseek.json 推导。 */
export const DEEPSEEK_MODELS = defineProviderCatalog("deepseek", "openai-completions", rawModels);
