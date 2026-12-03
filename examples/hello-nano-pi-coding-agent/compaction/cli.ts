import { join } from "node:path";
import {
	createAgentSession,
	SessionManager,
	SettingsManager,
} from "nano-pi-coding-agent";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";

async function main() {
	const { model, streamFn } = readCompatibleModel(process.env);
	const workspace = createBuggyMathWorkspace();
	const sessionDir = join(workspace.rootDir, "sessions");

	const initialPrompts = [
		"请用一句话记住：项目代号是 PHOENIX-9，用于研发实时日志分析服务。",
		"请用一句话记住：我们已拍板使用 PostgreSQL 存元数据、ClickHouse 存时序日志。",
		"请用一句话记住：当前第一步任务是修复 math.js 里的加法 bug，暂不改动其他文件。",
	];

	const settingsManager = SettingsManager.inMemory({
		compaction: {
			enabled: true,
			reserveTokens: 1,
			// 演示里故意调小保留预算，让 3 轮短对话也能稳定切出早期历史进行压缩。
			keepRecentTokens: 1,
		},
	});
	const sessionManager = SessionManager.create(workspace.cwd, sessionDir);
	const { session } = await createAgentSession({
		cwd: workspace.cwd,
		agentDir: workspace.agentDir,
		model,
		streamFn,
		settingsManager,
		sessionManager,
	});

	try {
		for (const [index, prompt] of initialPrompts.entries()) {
			console.log(`[第 ${index + 1} 轮][User] ${prompt}`);
			await session.prompt(prompt);
			console.log(
				`[第 ${index + 1} 轮][Assistant] ${session.getLastAssistantText() ?? ""}\n`,
			);
		}

		const beforeCount = session.messages.length;
		console.log(
			`--- 触发 session.compact()（压缩前消息数：${beforeCount}）---`,
		);
		const result = await session.compact(
			"务必保留项目代号、存储选型和当前第一步任务。",
		);
		const afterCount = session.messages.length;
		console.log(
			`压缩完成：消息数 ${beforeCount} → ${afterCount}，firstKeptEntryId=${result.firstKeptEntryId}，tokensBefore≈${result.tokensBefore}\n`,
		);
		console.log("--- 生成的压缩摘要 ---");
		console.log(`${result.summary}\n`);

		const followUp =
			"请用一句话复述：我们的项目代号、两套存储选型以及当前第一步任务分别是什么？";
		console.log(`[压缩后追问][User] ${followUp}`);
		await session.prompt(followUp);
		console.log(
			`[压缩后追问][Assistant] ${session.getLastAssistantText() ?? ""}`,
		);
	} finally {
		session.dispose();
		workspace.cleanup();
	}
}

await main();
