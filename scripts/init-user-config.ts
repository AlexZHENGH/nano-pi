import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** `initUserConfig()` 的输入选项。 */
export type InitUserConfigOptions = {
	/** 环境变量对象（默认 `process.env`，通常经 `node --env-file-if-exists=.env` 注入）。 */
	env?: NodeJS.ProcessEnv;
	/** 全局配置目录（默认 `~/.nano-pi/agent`）。 */
	agentDir?: string;
};

/** `initUserConfig()` 的执行结果。 */
export type InitUserConfigResult = {
	modelsFile: string;
	created: boolean;
};

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name]?.trim();
	if (!value) {
		throw new Error(`请在仓库根目录的 .env 中填写 ${name}`);
	}
	return value;
}

/**
 * 根据 `.env` 中的 `NANO_PI_OPENAI_COMPAT_*` 变量生成用户级 `<agentDir>/models.json`：
 * - 若目标文件已存在则立即熔断返回 `{ created: false }`，绝不覆盖用户既有配置；
 * - 不存在时创建目录并以 `0o600`（仅当前用户可读）写入配置，供独立二进制 `nano-pi` 开箱自举使用。
 */
export function initUserConfig(options: InitUserConfigOptions = {}): InitUserConfigResult {
	const env = options.env ?? process.env;
	const agentDir = resolve(options.agentDir ?? join(homedir(), ".nano-pi", "agent"));
	const modelsFile = join(agentDir, "models.json");

	if (existsSync(modelsFile)) {
		return { modelsFile, created: false };
	}

	const baseUrl = requireEnv(env, "NANO_PI_OPENAI_COMPAT_BASE_URL").replace(/\/$/, "");
	const model = requireEnv(env, "NANO_PI_OPENAI_COMPAT_MODEL");
	const apiKey = requireEnv(env, "NANO_PI_OPENAI_COMPAT_API_KEY");

	mkdirSync(agentDir, { recursive: true });
	const payload = { baseUrl, model, apiKey };
	writeFileSync(modelsFile, `${JSON.stringify(payload, null, 2)}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});

	return { modelsFile, created: true };
}

function parseAgentDirArg(argv: string[]): string | undefined {
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--agent-dir" && argv[i + 1]) {
			return argv[i + 1];
		}
	}
	return undefined;
}

const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
	const agentDir = parseAgentDirArg(process.argv.slice(2));
	const result = initUserConfig({ agentDir });
	if (!result.created) {
		console.log(`已检测到现有配置，熔断退出（未覆盖）：${result.modelsFile}`);
	} else {
		console.log(`已生成用户模型配置：${result.modelsFile}`);
		console.log("现在可以直接运行 ./packages/nano-pi-coding-agent/dist/nano-pi 体验自举。");
	}
}
