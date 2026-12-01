import { createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

/**
 * 用本地环境变量组装兼容 Chat Completions 的 provider 和模型。
 * @param env 本地命令行读取的环境变量。
 * @returns 可注册的 provider 和要调用的模型。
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
		contextWindow: 8192,
		maxTokens: 512,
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

/** 读取一项必需配置，缺失时指出需要填写的变量。 */
function requireSetting(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name]?.trim();
	if (!value) throw new Error(`请在仓库根目录的 .env 中填写 ${name}`);
	return value;
}
