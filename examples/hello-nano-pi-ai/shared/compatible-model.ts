import {
	createProvider,
	type Model,
	openAICompletionsApi,
	type Provider,
} from "nano-pi-ai";

/**
 * 用本地环境变量组装兼容 Chat Completions 的 provider 和模型。
 * @param env 命令行读取的环境变量。
 * @returns 可登记到 Models 的 provider 和要调用的模型。
 */
export function readCompatibleModel(env: NodeJS.ProcessEnv): {
	provider: Provider;
	model: Model;
} {
	const baseUrl = requireSetting(env, "NANO_PI_OPENAI_COMPAT_BASE_URL").replace(
		/\/$/,
		"",
	);
	const modelId = requireSetting(env, "NANO_PI_OPENAI_COMPAT_MODEL");
	const apiKey = requireSetting(env, "NANO_PI_OPENAI_COMPAT_API_KEY");

	const model: Model = {
		id: modelId,
		api: "openai-completions",
		provider: "my-provider",
		baseUrl,
	};

	// 与官方 pi-ai 保持一致：把密钥解析交给 provider.auth，模型调用处不再传递密钥。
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
