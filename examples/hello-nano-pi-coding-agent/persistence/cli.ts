import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contentText } from "nano-pi-ai";
import { createAgentSession, SessionManager } from "nano-pi-coding-agent";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";

/** 把磁盘上的 JSONL 文件渲染成直观的 `id / parentId` 树形摘要，便于观察追加与分叉结构。 */
function formatSessionTree(sessionFile: string): string {
	return readFileSync(sessionFile, "utf8")
		.trim()
		.split("\n")
		.map((line, index) => {
			const record = JSON.parse(line) as Record<string, unknown>;
			if (record.type === "session") {
				return `L${index + 1} [session] id=${record.id} version=${record.version}`;
			}
			const id = String(record.id ?? "");
			const parentId =
				record.parentId === null ? "root" : String(record.parentId);
			if (record.type === "message") {
				const msg = record.message as { role?: string; content?: unknown };
				const preview =
					typeof msg.content === "string"
						? msg.content
						: Array.isArray(msg.content)
							? contentText(msg.content as never)
							: "";
				const short = preview.replace(/\s+/g, " ").slice(0, 48);
				return `L${index + 1} [message:${msg.role}] id=${id} parent=${parentId} "${short}"`;
			}
			return `L${index + 1} [${record.type}] id=${id} parent=${parentId}`;
		})
		.join("\n");
}

async function runTurn(params: {
	cwd: string;
	agentDir: string;
	sessionManager: SessionManager;
	prompt: string;
	model: ReturnType<typeof readCompatibleModel>["model"];
	streamFn: ReturnType<typeof readCompatibleModel>["streamFn"];
}): Promise<string> {
	console.log(`[User] ${params.prompt}`);
	const { session } = await createAgentSession({
		cwd: params.cwd,
		agentDir: params.agentDir,
		model: params.model,
		streamFn: params.streamFn,
		sessionManager: params.sessionManager,
	});
	try {
		await session.prompt(params.prompt);
		return session.getLastAssistantText() ?? "(无文本回复)";
	} finally {
		session.dispose();
	}
}

async function main() {
	const { model, streamFn } = readCompatibleModel(process.env);
	const workspace = createBuggyMathWorkspace();
	const sessionDir = join(workspace.rootDir, "sessions");

	try {
		console.log("1. 创建持久化会话（第 1 轮）...");
		const manager1 = SessionManager.create(workspace.cwd, sessionDir);
		const reply1 = await runTurn({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			sessionManager: manager1,
			prompt: "请用一句话记住：本项目的代号是 ORION-7。",
			model,
			streamFn,
		});
		console.log(`[主线 第 1 轮] ${reply1}\n`);

		const sessionFile = manager1.getSessionFile();
		const rootLeafId = manager1.getLeafId();
		if (!sessionFile || !rootLeafId) {
			throw new Error("持久化会话未生成有效的 sessionFile 或 leafId");
		}

		console.log("2. 关闭后重新打开同一份 JSONL 续聊（主线第 2 轮）...");
		const managerMain = SessionManager.open(sessionFile);
		const replyMain = await runTurn({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			sessionManager: managerMain,
			prompt:
				"主线假设：我们决定用 Redis 缓存。请用一句话复述项目代号和缓存选型。",
			model,
			streamFn,
		});
		console.log(`[主线 第 2 轮] ${replyMain}\n`);

		console.log(`3. 从第 1 轮叶节点 ${rootLeafId} 分叉出新分支...`);
		const managerBranch = SessionManager.open(sessionFile);
		managerBranch.branch(rootLeafId);
		const replyBranch = await runTurn({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			sessionManager: managerBranch,
			prompt: "请用一句话回答：我们项目的代号是什么？目前有讨论过 Redis 吗？",
			model,
			streamFn,
		});
		console.log(`[新分支 第 2 轮] ${replyBranch}\n`);

		console.log("--- 磁盘 JSONL 条目树（清理临时目录前）---");
		console.log(formatSessionTree(sessionFile));
	} finally {
		workspace.cleanup();
	}
}

await main();
