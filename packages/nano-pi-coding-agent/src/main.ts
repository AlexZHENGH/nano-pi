import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { StreamFn } from "nano-pi-agent-core";
import { createModels, createProvider, type Model, openAICompletionsApi } from "nano-pi-ai";
import { formatCliHelp, parseCliArgs } from "./cli-args.ts";
import { DefaultResourceLoader } from "./core/resources.ts";
import { createAgentSession } from "./core/session.ts";
import { SessionManager } from "./core/session-manager.ts";
import { SettingsManager } from "./core/settings.ts";
import { runInteractiveMode } from "./modes/interactive.ts";
import { runPrintMode } from "./modes/print.ts";
import { runRpcMode } from "./modes/rpc.ts";

/** 编译期由 `bun build --compile --define __NANO_PI_VERSION__=...` 注入的版本常量。 */
declare const __NANO_PI_VERSION__: string | undefined;

/**
 * 判断模块 URL 是否位于 Bun 单文件编译二进制的虚拟文件系统中（对齐官方 `pi` 的 `config.ts`）：
 * Bun 编译产物的 `import.meta.url` 会包含 `"$bunfs"`、`~BUN` 或 `%7EBUN`。
 */
export function isBunBinaryUrl(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	metaUrl: string,
): boolean {
	// TODO: 判定 metaUrl 是否包含 "$bunfs"、"~BUN" 或 "%7EBUN"
	throw new Error("TODO: 尚未实现 isBunBinaryUrl()");
}

/**
 * 解析当前 CLI 版本号：
 * - 若编译期已注入非空字符串 `__NANO_PI_VERSION__`（用 `typeof __NANO_PI_VERSION__ === "string"` 安全检查），返回该值；
 * - 否则在源码开发直跑模式下返回 `"0.1.0-dev"`，避免二进制运行时再去磁盘寻找 `package.json`。
 */
export function resolveCliVersion(): string {
	// TODO: 读取编译期注入的 __NANO_PI_VERSION__，未注入时回退为 "0.1.0-dev"
	throw new Error("TODO: 尚未实现 resolveCliVersion()");
}

/** 用户级 `<agentDir>/models.json` 的简化模型配置结构。 */
export type UserModelConfig = {
	baseUrl: string;
	model: string;
	apiKey: string;
};

/** 从用户全局目录读取 `<agentDir>/models.json`；文件不存在或字段不完整时返回 `undefined`。 */
export function readUserModelConfig(agentDir: string): UserModelConfig | undefined {
	const modelsFile = join(agentDir, "models.json");
	if (!existsSync(modelsFile)) {
		return undefined;
	}
	const parsed = JSON.parse(readFileSync(modelsFile, "utf8")) as Partial<UserModelConfig>;
	const baseUrl = parsed.baseUrl?.trim().replace(/\/$/, "");
	const model = parsed.model?.trim();
	const apiKey = parsed.apiKey?.trim();
	if (!baseUrl || !model || !apiKey) {
		return undefined;
	}
	return { baseUrl, model, apiKey };
}

/**
 * 解析模型与 `streamFn`：
 * 1. `--offline` 返回离线占位模型；
 * 2. 优先读取 `NANO_PI_OPENAI_COMPAT_*` 环境变量；
 * 3. 环境变量未设齐时兜底读取用户级 `<agentDir>/models.json`。
 */
function resolveCliModel(
	env: NodeJS.ProcessEnv,
	agentDir: string,
	offline: boolean,
): { model: Model; streamFn: StreamFn } {
	if (offline) {
		const model: Model = {
			id: "offline-model",
			name: "offline-model",
			provider: "offline",
			api: "openai-completions",
			baseUrl: "http://localhost:0",
			contextWindow: 32768,
			maxTokens: 1024,
		};
		const streamFn: StreamFn = () => {
			throw new Error("当前处于 --offline 模式，未配置真实模型服务");
		};
		return { model, streamFn };
	}

	const fileConfig = readUserModelConfig(agentDir);
	const baseUrl =
		env.NANO_PI_OPENAI_COMPAT_BASE_URL?.trim().replace(/\/$/, "") || fileConfig?.baseUrl;
	const modelId = env.NANO_PI_OPENAI_COMPAT_MODEL?.trim() || fileConfig?.model;
	const apiKey = env.NANO_PI_OPENAI_COMPAT_API_KEY?.trim() || fileConfig?.apiKey;
	if (!baseUrl || !modelId || !apiKey) {
		const modelsFile = join(agentDir, "models.json");
		throw new Error(
			[
				"缺少模型配置，请任选以下方式之一：",
				`1. 在仓库根目录运行 pnpm nano-pi:init，自动从 .env 生成 ${modelsFile}；`,
				"2. 设置环境变量 NANO_PI_OPENAI_COMPAT_BASE_URL、NANO_PI_OPENAI_COMPAT_MODEL 与 NANO_PI_OPENAI_COMPAT_API_KEY；",
				"3. 仅做离线验证时追加 --offline 参数。",
			].join("\n"),
		);
	}

	const model: Model = {
		id: modelId,
		name: modelId,
		provider: "nano-pi",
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

/** `nano-pi` CLI 主函数：解析参数、装配 `AgentSession` 并按模式分发执行。 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
	const args = parseCliArgs(argv);
	if (args.version) {
		process.stdout.write(`${resolveCliVersion()}\n`);
		return;
	}
	if (args.help) {
		process.stdout.write(`${formatCliHelp()}\n`);
		return;
	}

	const { model, streamFn } = resolveCliModel(process.env, args.agentDir, args.offline);
	const settingsManager = SettingsManager.create(args.cwd, args.agentDir);
	const resourceLoader = new DefaultResourceLoader({
		cwd: args.cwd,
		agentDir: args.agentDir,
		settingsManager,
		additionalExtensionPaths: args.extensions,
	});
	await resourceLoader.reload();

	const sessionManager = args.noSession
		? SessionManager.inMemory(args.cwd)
		: SessionManager.create(args.cwd, args.sessionDir ?? join(args.agentDir, "sessions"));

	const { session } = await createAgentSession({
		cwd: args.cwd,
		agentDir: args.agentDir,
		model,
		streamFn,
		settingsManager,
		resourceLoader,
		sessionManager,
		excludeTools: args.excludeTools,
	});

	try {
		if (args.mode === "rpc") {
			await runRpcMode(session);
			return;
		}
		if (args.mode === "text" || args.mode === "json") {
			if (!args.prompt?.trim()) {
				throw new Error("print 模式必须提供非空提示词");
			}
			await runPrintMode(session, {
				mode: args.mode,
				prompt: args.prompt,
			});
			return;
		}
		await runInteractiveMode(session, {
			initialPrompt: args.prompt,
		});
	} finally {
		session.dispose();
	}
}
