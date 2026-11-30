import { defineProviderCatalog } from "./catalog-types.ts";
import rawModels from "./data/openai.json" with { type: "json" };

/** OpenAI 内置模型目录，键名与协议类型直接从 openai.json 推导。 */
export const OPENAI_MODELS = defineProviderCatalog("openai", "openai-responses", rawModels);
