import { join } from "node:path";
import {
	createAgentSession,
	DefaultResourceLoader,
	runInteractiveMode,
	SessionManager,
	SettingsManager,
} from "nano-pi-coding-agent";
import safetyGuardExtension from "../extensions/safety-guard.ts";
import sessionBannerExtension from "../extensions/session-banner.ts";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";

/** 启动完整的 `nano-pi-coding-agent` 交互式全屏终端界面。 */
async function main() {
	const { model, streamFn } = readCompatibleModel(process.env);
	const workspace = createBuggyMathWorkspace();
	const sessionDir = join(workspace.rootDir, "sessions");

	const settingsManager = SettingsManager.create(
		workspace.cwd,
		workspace.agentDir,
	);
	const resourceLoader = new DefaultResourceLoader({
		cwd: workspace.cwd,
		agentDir: workspace.agentDir,
		settingsManager,
		extensionFactories: [safetyGuardExtension, sessionBannerExtension],
	});
	await resourceLoader.reload();

	const sessionManager = SessionManager.create(workspace.cwd, sessionDir);
	const { session } = await createAgentSession({
		cwd: workspace.cwd,
		agentDir: workspace.agentDir,
		model,
		streamFn,
		settingsManager,
		resourceLoader,
		sessionManager,
	});

	const initialPrompt = process.argv
		.slice(2)
		.filter((arg) => arg !== "--")
		.join(" ")
		.trim();

	try {
		await runInteractiveMode(session, {
			initialPrompt: initialPrompt || undefined,
		});
	} finally {
		session.dispose();
		workspace.cleanup();
	}
}

await main();
