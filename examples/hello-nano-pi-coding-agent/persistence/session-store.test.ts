import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contentText, type Message } from "nano-pi-ai";
import { createAgentSession, SessionManager } from "nano-pi-coding-agent";
import { describe, expect, it } from "vitest";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import {
	createScriptedStream,
	createTestModel,
	makeAssistantMessage,
} from "../shared/scripted-stream.ts";

/** 从发给模型的 `Context.messages` 中拼接全部文本，便于验证上下文继承与分支隔离。 */
function flattenMessages(messages: readonly Message[]): string {
	return messages
		.map((msg) =>
			typeof msg.content === "string" ? msg.content : contentText(msg.content),
		)
		.join("\n");
}

describe("nano-pi-coding-agent SessionManager 追加式 JSONL 会话树与分支", () => {
	it.skip("延迟 flush：SessionManager.create() 不会创建空文件，首次产生对话后一次性写入 header 与条目", async () => {
		const workspace = createBuggyMathWorkspace();
		const sessionDir = join(workspace.rootDir, "sessions");
		try {
			const sessionManager = SessionManager.create(workspace.cwd, sessionDir);
			const sessionFile = sessionManager.getSessionFile();
			if (!sessionFile) {
				throw new Error("SessionManager.create() 应生成有效的 sessionFile");
			}
			// 创建瞬间尚未有任何对话，磁盘上不应提前生成空 JSONL 文件。
			expect(existsSync(sessionFile)).toBe(false);

			const { streamFn } = createScriptedStream([
				makeAssistantMessage([{ type: "text", text: "已记住代号 ORION-7。" }]),
			]);
			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn,
				sessionManager,
			});

			try {
				await session.prompt("请记住我们的项目代号是 ORION-7。");
			} finally {
				session.dispose();
			}

			// 对话完成后文件已落盘：首行是 session header，其后是 user 与 assistant 两条消息。
			expect(existsSync(sessionFile)).toBe(true);
			const lines = readFileSync(sessionFile, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as Record<string, unknown>);
			expect(lines[0]).toMatchObject({
				type: "session",
				version: 3,
				cwd: workspace.cwd,
			});
			expect(lines).toHaveLength(3);
			expect(lines[1]).toMatchObject({ type: "message", parentId: null });
			expect(lines[2]).toMatchObject({
				type: "message",
				parentId: lines[1]?.id,
			});
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("断点恢复：关闭会话后通过 SessionManager.open() 重建上下文并继续追问", async () => {
		const workspace = createBuggyMathWorkspace();
		const sessionDir = join(workspace.rootDir, "sessions");
		try {
			// 第一轮：创建持久化会话并落盘。
			const manager1 = SessionManager.create(workspace.cwd, sessionDir);
			const turn1Stream = createScriptedStream([
				makeAssistantMessage([
					{ type: "text", text: "已记住：项目代号是 ORION-7。" },
				]),
			]);
			const { session: session1 } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: turn1Stream.streamFn,
				sessionManager: manager1,
			});
			try {
				await session1.prompt("请记住我们的项目代号是 ORION-7。");
			} finally {
				session1.dispose();
			}

			const sessionFile = manager1.getSessionFile();
			if (!sessionFile) {
				throw new Error("未获取到持久化 sessionFile");
			}
			const turn1Count = manager1.getEntryCount();

			// 第二轮：重新打开同一份 JSONL 继续对话。
			const manager2 = SessionManager.open(sessionFile);
			const turn2Stream = createScriptedStream([
				makeAssistantMessage([
					{ type: "text", text: "你刚才提到的项目代号是 ORION-7。" },
				]),
			]);
			const { session: session2 } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: turn2Stream.streamFn,
				sessionManager: manager2,
			});
			try {
				await session2.prompt("我刚才说的项目代号是什么？");
				expect(session2.getLastAssistantText()).toContain("ORION-7");
			} finally {
				session2.dispose();
			}

			// 第二轮发给模型的 Context 自动继承了第一轮历史，且磁盘条目数严格增长。
			expect(manager2.getEntryCount()).toBeGreaterThan(turn1Count);
			const sentText = flattenMessages(
				turn2Stream.recordedContexts[0]?.messages ?? [],
			);
			expect(sentText).toContain("ORION-7");
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("同文件分支：branch(leafId) 切回历史节点后，旧分支不丢失且新分支不携带旧分支消息", async () => {
		const workspace = createBuggyMathWorkspace();
		const sessionDir = join(workspace.rootDir, "sessions");
		try {
			// 1. 公共根节点（第 1 轮）。
			const manager1 = SessionManager.create(workspace.cwd, sessionDir);
			const { session: s1 } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: createScriptedStream([
					makeAssistantMessage([
						{ type: "text", text: "首轮公共背景已记录。" },
					]),
				]).streamFn,
				sessionManager: manager1,
			});
			try {
				await s1.prompt("公共背景：我们要为服务选型存储方案。");
			} finally {
				s1.dispose();
			}
			const sessionFile = manager1.getSessionFile();
			const rootLeafId = manager1.getLeafId();
			if (!sessionFile || !rootLeafId) {
				throw new Error("未获取到有效的 sessionFile 或 rootLeafId");
			}

			// 2. 沿主线继续（第 2 轮 A：讨论 Redis）。
			const managerMain = SessionManager.open(sessionFile);
			const { session: sMain } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: createScriptedStream([
					makeAssistantMessage([
						{ type: "text", text: "主线方案：使用 Redis 缓存。" },
					]),
				]).streamFn,
				sessionManager: managerMain,
			});
			try {
				await sMain.prompt("主线探索：分析一下 Redis。");
			} finally {
				sMain.dispose();
			}
			const mainEntryCount = managerMain.getEntryCount();

			// 3. 拨回第 1 轮叶节点分叉（第 2 轮 B：讨论 SQLite）。
			const managerBranch = SessionManager.open(sessionFile);
			expect(() => managerBranch.branch("non-existent-id")).toThrow();
			managerBranch.branch(rootLeafId);

			const branchStream = createScriptedStream([
				makeAssistantMessage([
					{ type: "text", text: "分支方案：使用 SQLite 持久化。" },
				]),
			]);
			const { session: sBranch } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: branchStream.streamFn,
				sessionManager: managerBranch,
			});
			try {
				await sBranch.prompt("分支探索：改用 SQLite 怎么样？");
				expect(sBranch.getLastAssistantText()).toContain("SQLite");
			} finally {
				sBranch.dispose();
			}

			// 追加式日志：磁盘总条目数严格增长，旧分支（Redis）仍完整保存在同一份文件中。
			expect(managerBranch.getEntryCount()).toBeGreaterThan(mainEntryCount);
			const rawJsonl = readFileSync(sessionFile, "utf8");
			expect(rawJsonl).toContain("Redis");
			expect(rawJsonl).toContain("SQLite");

			// 发给模型的分支上下文只包含公共第 1 轮，不含被切走的 Redis 讨论。
			const branchContextText = flattenMessages(
				branchStream.recordedContexts[0]?.messages ?? [],
			);
			expect(branchContextText).toContain("公共背景");
			expect(branchContextText).not.toContain("Redis");
		} finally {
			workspace.cleanup();
		}
	});
});
