import type { StreamFn } from "nano-pi-agent-core";
import {
	createModels,
	createProvider,
	type Model,
	openAICompletionsApi,
} from "nano-pi-ai";

/**
 * 使用自研 `nano-pi-ai` 从根目录 `.env` 组装兼容 Chat Completions 的 `model` 与 `streamFn`。
 * 缺失必需环境变量时抛出明确提示，不在命令行入口中混入离线假数据。
 */
export function readCompatibleModel(env: NodeJS.ProcessEnv): {
	model: Model;
	streamFn: StreamFn;
} {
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

	const models = createModels();
	models.setProvider(provider);
	const streamFn: StreamFn = (targetModel, context, options) =>
		models.stream(targetModel, context, options);

	return { model, streamFn };
}

function requireSetting(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name]?.trim();
	if (!value) throw new Error(`请在仓库根目录的 .env 中填写 ${name}`);
	return value;
}
