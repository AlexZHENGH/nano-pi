import {
	createModels,
	createProvider,
	type Model,
	openAICompletionsApi,
} from "nano-pi-ai";

/**
 * 用本地环境变量组装兼容 Chat Completions 的 `nano-pi-ai` 模型与已登记的 `Models` 实例。
 * @param env 本地命令行读取的环境变量。
 * @returns 已登记 provider 的 `models` 和目标 `model`。
 */
export function readCompatibleModel(env: NodeJS.ProcessEnv) {
	const baseUrl = requireSetting(env, "NANO_PI_OPENAI_COMPAT_BASE_URL").replace(
		/\/$/,
		"",
	);
	const modelId = requireSetting(env, "NANO_PI_OPENAI_COMPAT_MODEL");
	const apiKey = requireSetting(env, "NANO_PI_OPENAI_COMPAT_API_KEY");

	const model: Model = {
		id: modelId,
		name: modelId,
		provider: "my-provider",
		api: "openai-completions",
		baseUrl,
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

	const models = createModels();
	models.setProvider(provider);

	return { models, model };
}

/** 读取一项必需配置，缺失时指出需要填写的变量。 */
function requireSetting(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name]?.trim();
	if (!value) throw new Error(`请在仓库根目录的 .env 中填写 ${name}`);
	return value;
}
