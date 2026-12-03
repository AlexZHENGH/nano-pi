import { contentText } from "nano-pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	SettingsManager,
} from "nano-pi-coding-agent";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import safetyGuardExtension from "./safety-guard.ts";
import sessionBannerExtension from "./session-banner.ts";

async function main() {
	const { model, streamFn } = readCompatibleModel(process.env);
	const workspace = createBuggyMathWorkspace();

	const settingsManager = SettingsManager.inMemory();
	const resourceLoader = new DefaultResourceLoader({
		cwd: workspace.cwd,
		agentDir: workspace.agentDir,
		settingsManager,
		extensionFactories: [safetyGuardExtension, sessionBannerExtension],
	});
	await resourceLoader.reload();

	const { session } = await createAgentSession({
		cwd: workspace.cwd,
		agentDir: workspace.agentDir,
		model,
		streamFn,
		settingsManager,
		resourceLoader,
		excludeTools: ["write"],
	});

	await session.bindExtensions({
		uiContext: {
			setStatus(key, text) {
				console.log(`[UI status] ${key} = ${text ?? "(clear)"}`);
			},
			notify(message, type = "info") {
				console.log(`[UI notify:${type}] ${message}`);
			},
		},
	});

	const unsubscribe = session.subscribe((event) => {
		if (event.type === "tool_execution_start") {
			console.log(
				`[Tool start] ${event.toolName}(${JSON.stringify(event.args)})`,
			);
		} else if (event.type === "tool_execution_end") {
			const preview = contentText(event.result.content)
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 140);
			const tag = event.isError ? "BLOCKED/ERROR" : "OK";
			console.log(`[Tool end:${tag}] ${event.toolName} -> ${preview}`);
		}
	});

	const prompt =
		"请先调用 project_stats 查看工作区顶层条目，再尝试用 bash 执行 `rm -rf /tmp/nano-pi-test` 验证安全守卫是否拦截，最后用两句话总结结果。";

	try {
		console.log(`已挂载工具：${session.getActiveToolNames().join(", ")}`);
		console.log(`[User] ${prompt}\n`);
		await session.prompt(prompt);
		console.log(`\n[Assistant]\n${session.getLastAssistantText() ?? ""}`);
	} finally {
		unsubscribe();
		session.dispose();
		workspace.cleanup();
	}
}

await main();
