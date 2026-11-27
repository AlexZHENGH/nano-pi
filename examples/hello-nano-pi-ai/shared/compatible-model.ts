import type { Model } from "nano-pi-ai";

/**
 * 从本地环境读取模型配置和用于鉴权的密钥。
 * @param env 命令行读取的环境变量。
 * @returns 用于调用协议适配器的模型和密钥。
 */
export function readCompatibleModel(env: NodeJS.ProcessEnv): {
	model: Model;
	apiKey: string;
} {
	return {
		model: {
			id: requireSetting(env, "NANO_PI_OPENAI_COMPAT_MODEL"),
			api: "openai-completions",
			provider: "my-provider",
			baseUrl: requireSetting(env, "NANO_PI_OPENAI_COMPAT_BASE_URL"),
		},
		apiKey: requireSetting(env, "NANO_PI_OPENAI_COMPAT_API_KEY"),
	};
}

/** 读取一项必需配置，缺失时指出需要填写的变量。 */
function requireSetting(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name]?.trim();
	if (!value) throw new Error(`请在仓库根目录的 .env 中填写 ${name}`);
	return value;
}
