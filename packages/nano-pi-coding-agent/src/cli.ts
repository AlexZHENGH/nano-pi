#!/usr/bin/env node
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { StreamFn } from "nano-pi-agent-core";
import { createModels, createProvider, type Model, openAICompletionsApi } from "nano-pi-ai";
import { formatCliHelp, parseCliArgs } from "./cli-args.ts";
import { DefaultResourceLoader } from "./core/resources.ts";
import { createAgentSession } from "./core/session.ts";
import { SessionManager } from "./core/session-manager.ts";
import { SettingsManager } from "./core/settings.ts";
// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后将用到 runInteractiveMode，完成后删除这一行
import { runInteractiveMode } from "./modes/interactive.ts";
import { runPrintMode } from "./modes/print.ts";
import { runRpcMode } from "./modes/rpc.ts";

/** 从环境变量构造 OpenAI 兼容模型与 `streamFn`；`--offline` 时返回离线占位模型。 */
function resolveCliModel(
	env: NodeJS.ProcessEnv,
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

	const baseUrl = env.NANO_PI_OPENAI_COMPAT_BASE_URL?.trim().replace(/\/$/, "");
	const modelId = env.NANO_PI_OPENAI_COMPAT_MODEL?.trim();
	const apiKey = env.NANO_PI_OPENAI_COMPAT_API_KEY?.trim();
	if (!baseUrl || !modelId || !apiKey) {
		throw new Error(
			"缺少模型配置：请设置 NANO_PI_OPENAI_COMPAT_BASE_URL、NANO_PI_OPENAI_COMPAT_MODEL 与 NANO_PI_OPENAI_COMPAT_API_KEY（或传 --offline）",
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

/** `nano-pi` CLI 主入口：解析参数、装配 `AgentSession` 并按模式分发执行。 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
	const args = parseCliArgs(argv);
	if (args.help) {
		process.stdout.write(`${formatCliHelp()}\n`);
		return;
	}

	const { model, streamFn } = resolveCliModel(process.env, args.offline);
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
		// TODO: 在 interactive 分支调用 await runInteractiveMode(session, { initialPrompt: args.prompt })
		throw new Error("TODO: 尚未接入 interactive 模式");
	} finally {
		session.dispose();
	}
}

const invokedAsScript = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedAsScript) {
	main().catch((error) => {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`nano-pi 错误：${message}\n`);
		process.exitCode = 1;
	});
}
