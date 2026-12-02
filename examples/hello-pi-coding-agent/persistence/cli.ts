import { join } from "node:path";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import { createProviderRuntime } from "../shared/runtime.ts";
import {
	formatSessionTree,
	resumePersistentSession,
	startPersistentSession,
} from "./session-store.ts";

async function main() {
	const { provider, model } = readCompatibleModel(process.env);
	const modelRuntime = await createProviderRuntime(provider);
	const workspace = createBuggyMathWorkspace();
	const sessionDir = join(workspace.rootDir, "sessions");

	try {
		console.log("1. 创建持久化会话（第 1 轮）...");
		const turn1 = await startPersistentSession({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			sessionDir,
			modelRuntime,
			model,
			prompt: "请用一句话记住：本项目的代号是 ORION-7。",
		});
		console.log(`[主线 第 1 轮] ${turn1.reply}\n`);

		console.log("2. 关闭后重新打开同一份 JSONL 续聊（主线第 2 轮）...");
		const mainTurn = await resumePersistentSession({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			sessionFile: turn1.sessionFile,
			modelRuntime,
			model,
			prompt:
				"主线假设：我们决定用 Redis 缓存。请用一句话复述项目代号和缓存选型。",
		});
		console.log(`[主线 第 2 轮] ${mainTurn.reply}\n`);

		console.log(`3. 从第 1 轮叶节点 ${turn1.leafId} 分叉出新分支...`);
		const branchTurn = await resumePersistentSession({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			sessionFile: turn1.sessionFile,
			modelRuntime,
			model,
			branchFromId: turn1.leafId,
			prompt: "请用一句话回答：我们项目的代号是什么？目前有讨论过 Redis 吗？",
		});
		console.log(`[新分支 第 2 轮] ${branchTurn.reply}\n`);

		console.log("--- 磁盘 JSONL 条目树（清理临时目录前）---");
		console.log(formatSessionTree(turn1.sessionFile));
	} finally {
		workspace.cleanup();
	}
}

await main();
