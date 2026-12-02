import { createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

/**
 * 用本地 `.env` 环境变量组装兼容 Chat Completions 的 `provider` 和 `model`。
 * 缺失必需变量时抛出明确提示，不再在命令行入口里混入离线假数据。
 */
export function readCompatibleModel(env: NodeJS.ProcessEnv) {
	const baseUrl = requireSetting(env, "NANO_PI_OPENAI_COMPAT_BASE_URL").replace(
		/\/$/,
		"",
	);
	const modelId = requireSetting(env, "NANO_PI_OPENAI_COMPAT_MODEL");
	const apiKey = requireSetting(env, "NANO_PI_OPENAI_COMPAT_API_KEY");

	const model: Model<"openai-completions"> = {
		id: modelId,
		name: modelId,
		provider: "my-provider",
		api: "openai-completions",
		baseUrl,
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 32768,
		maxTokens: 1024,
	};

	const provider = createProvider({
		id: model.provider,
		models: [model],
		api: openAICompletionsApi(),
		auth: {
			apiKey: {
				name: "nano-pi",
				resolve: async () => ({ auth: { apiKey } }),
			},
		},
	});

	return { provider, model };
}

/** 读取一项必需的 `.env` 配置，缺失时指出需要填写的变量名。 */
function requireSetting(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name]?.trim();
	if (!value) throw new Error(`请在仓库根目录的 .env 中填写 ${name}`);
	return value;
}
