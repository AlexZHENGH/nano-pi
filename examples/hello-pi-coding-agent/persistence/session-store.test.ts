import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	contentText,
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import { createProviderRuntime } from "../shared/runtime.ts";
import {
	resumePersistentSession,
	startPersistentSession,
} from "./session-store.ts";

/** 从传给模型的 `Context.messages` 中拼接所有文本，便于断言上下文是否包含或隔离了特定历史。 */
function flattenContextText(messages: readonly { content: unknown }[]): string {
	return messages
		.map((m) =>
			typeof m.content === "string"
				? m.content
				: Array.isArray(m.content)
					? contentText(m.content as never)
					: "",
		)
		.join("\n");
}

describe("pi-coding-agent SessionManager JSONL 持久化、断点恢复与同文件分支", () => {
	it.skip("SessionManager.create() 落盘 JSONL，关闭后通过 SessionManager.open() 恢复完整上下文继续追问", async () => {
		const workspace = createBuggyMathWorkspace();
		const sessionDir = join(workspace.rootDir, "sessions");
		try {
			let secondTurnContext = "";
			const faux = fauxProvider();
			faux.setResponses([
				fauxAssistantMessage("已记住：项目代号是 ORION-7。"),
				(context) => {
					secondTurnContext = flattenContextText(context.messages);
					return fauxAssistantMessage("你刚才提到的项目代号是 ORION-7。");
				},
			]);
			const modelRuntime = await createProviderRuntime(faux.provider);

			// 第一轮：创建持久化会话并落盘。
			const turn1 = await startPersistentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				sessionDir,
				modelRuntime,
				model: faux.getModel(),
				prompt: "请记住我们的项目代号是 ORION-7。",
			});

			expect(existsSync(turn1.sessionFile)).toBe(true);
			expect(turn1.leafId).toBeTruthy();

			// 检查磁盘上的 JSONL 首行必须是 session header。
			const firstLine = readFileSync(turn1.sessionFile, "utf8").split("\n")[0];
			expect(JSON.parse(firstLine)).toMatchObject({
				type: "session",
				cwd: workspace.cwd,
			});

			// 第二轮：重新打开同一份 JSONL 文件继续追问。
			const turn2 = await resumePersistentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				sessionFile: turn1.sessionFile,
				modelRuntime,
				model: faux.getModel(),
				prompt: "我刚才说的项目代号是什么？",
			});

			expect(turn2.entryCount).toBeGreaterThan(turn1.entryCount);
			// 第二轮发给模型的 Context 必须自动带回第一轮的用户提问与助手回复。
			expect(secondTurnContext).toContain("ORION-7");
			expect(turn2.reply).toContain("ORION-7");
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("通过 sessionManager.branch(leafId) 在同一份 JSONL 中分叉探索：旧分支不丢失、新分支不携带旧分支消息", async () => {
		const workspace = createBuggyMathWorkspace();
		const sessionDir = join(workspace.rootDir, "sessions");
		try {
			let branchTurnContext = "";
			const faux = fauxProvider();
			faux.setResponses([
				fauxAssistantMessage("好的，首轮背景已记录。"),
				fauxAssistantMessage("主线方案：使用 Redis 缓存。"),
				(context) => {
					branchTurnContext = flattenContextText(context.messages);
					return fauxAssistantMessage("分支方案：使用 SQLite 持久化。");
				},
			]);
			const modelRuntime = await createProviderRuntime(faux.provider);

			// 1. 公共根节点（第一轮）。
			const rootTurn = await startPersistentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				sessionDir,
				modelRuntime,
				model: faux.getModel(),
				prompt: "公共背景：我们要为服务选型存储方案。",
			});

			// 2. 沿主线继续（第二轮 A：讨论 Redis）。
			const mainTurn = await resumePersistentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				sessionFile: rootTurn.sessionFile,
				modelRuntime,
				model: faux.getModel(),
				prompt: "主线探索：分析一下 Redis。",
			});

			// 3. 切回第一轮末尾 leafId，在同一份 JSONL 中分叉（第二轮 B：讨论 SQLite）。
			const branchTurn = await resumePersistentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				sessionFile: rootTurn.sessionFile,
				modelRuntime,
				model: faux.getModel(),
				branchFromId: rootTurn.leafId,
				prompt: "分支探索：改用 SQLite 怎么样？",
			});

			// 追加式日志：总条目数严格增长，旧分支（Redis）仍完整保留在磁盘 JSONL 中。
			expect(branchTurn.entryCount).toBeGreaterThan(mainTurn.entryCount);
			const rawJsonl = readFileSync(rootTurn.sessionFile, "utf8");
			expect(rawJsonl).toContain("Redis");
			expect(rawJsonl).toContain("SQLite");

			// 但新分支发给模型的 Context 只包含公共首轮，不含主线的 Redis 讨论。
			expect(branchTurnContext).toContain("公共背景");
			expect(branchTurnContext).not.toContain("Redis");
			expect(branchTurn.reply).toContain("SQLite");
		} finally {
			workspace.cleanup();
		}
	});
});
