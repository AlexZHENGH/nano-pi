import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMessage } from "nano-pi-agent-core";
import { contentText } from "nano-pi-ai";
import {
	COMPACTION_SUMMARY_PREFIX,
	createAgentSession,
	SessionManager,
	SettingsManager,
	SUMMARIZATION_SYSTEM_PROMPT,
} from "nano-pi-coding-agent";
import { describe, expect, it } from "vitest";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import {
	createScriptedStream,
	createTestModel,
	makeAssistantMessage,
} from "../shared/scripted-stream.ts";

/** 提取单条消息的纯文本，便于断言上下文内容。 */
function messageText(msg: AgentMessage | undefined): string {
	if (!msg) return "";
	if (msg.role === "user") return msg.content;
	if (msg.role === "assistant" || msg.role === "toolResult") {
		return contentText(msg.content);
	}
	return "";
}

describe("nano-pi-coding-agent 上下文压缩（session.compact() 与 Split Turn 双请求）", () => {
	it.skip("常规多轮压缩：使用官方提示词生成摘要、追加 compaction 条目且重新 open() 后上下文保持瘦身", async () => {
		const workspace = createBuggyMathWorkspace();
		const sessionDir = join(workspace.rootDir, "sessions");
		try {
			const scripted = createScriptedStream([
				makeAssistantMessage([
					{ type: "text", text: "已记录项目代号为 PHOENIX-9。" },
				]),
				makeAssistantMessage([
					{ type: "text", text: "已记录数据库选型为 PostgreSQL。" },
				]),
				makeAssistantMessage([
					{ type: "text", text: "已记录接口协议为 gRPC。" },
				]),
				// 第 4 次调用：session.compact() 的摘要请求。
				makeAssistantMessage([
					{
						type: "text",
						text: "## Goal\n完成 PHOENIX-9 后端服务搭建。\n\n## Key Decisions\n- **数据库**：PostgreSQL\n- **协议**：gRPC",
					},
				]),
				// 第 5 次调用：压缩后的追问。
				makeAssistantMessage([
					{
						type: "text",
						text: "根据摘要，项目代号是 PHOENIX-9，数据库是 PostgreSQL。",
					},
				]),
			]);

			const settingsManager = SettingsManager.inMemory({
				compaction: {
					enabled: true,
					reserveTokens: 1,
					// 大于最后一轮助手回复、小于最后一轮总 token，确保切点落在第 3 轮 user 上（常规单请求压缩）。
					keepRecentTokens: 6,
				},
			});
			const sessionManager = SessionManager.create(workspace.cwd, sessionDir);
			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: scripted.streamFn,
				settingsManager,
				sessionManager,
			});

			try {
				await session.prompt("背景 1：项目代号是 PHOENIX-9。");
				await session.prompt("背景 2：数据库选用 PostgreSQL。");
				await session.prompt("背景 3：服务间通信采用 gRPC。");

				const beforeCount = session.messages.length;
				expect(beforeCount).toBe(6);

				const result = await session.compact("保留项目代号与技术选型");
				expect(result.summary).toContain("PHOENIX-9");
				expect(result.tokensBefore).toBeGreaterThan(0);

				// 压缩后内存上下文立刻瘦身，且首条消息带有官方 COMPACTION_SUMMARY_PREFIX。
				expect(session.messages.length).toBeLessThan(beforeCount);
				expect(messageText(session.messages[0])).toContain(
					COMPACTION_SUMMARY_PREFIX,
				);
				expect(messageText(session.messages[0])).toContain("PHOENIX-9");

				// 检查发给模型的摘要请求：使用专用系统提示词、不携带工具、含 <conversation> 与 Additional focus。
				const summaryReq = scripted.recordedContexts[3];
				expect(summaryReq?.systemPrompt).toBe(SUMMARIZATION_SYSTEM_PROMPT);
				expect(summaryReq?.tools).toBeUndefined();
				const summaryReqText = messageText(summaryReq?.messages[0]);
				expect(summaryReqText).toContain("<conversation>");
				expect(summaryReqText).toContain("PHOENIX-9");
				expect(summaryReqText).toContain(
					"Additional focus: 保留项目代号与技术选型",
				);

				// 压缩后继续追问。
				await session.prompt("请复述项目代号和数据库选型。");
				expect(session.getLastAssistantText()).toContain("PHOENIX-9");
			} finally {
				session.dispose();
			}

			// 磁盘 JSONL 完整保留所有原始轮次，并在末尾追加了 compaction 条目。
			const sessionFile = sessionManager.getSessionFile();
			if (!sessionFile) {
				throw new Error("未获取到持久化 sessionFile");
			}
			const rawJsonl = readFileSync(sessionFile, "utf8");
			expect(rawJsonl).toContain('"type":"compaction"');
			expect(rawJsonl).toContain("背景 1：项目代号是 PHOENIX-9。");

			// 重新 open() 后，buildSessionContext() 自动从最新 compaction 重建瘦身上下文。
			const reopened = SessionManager.open(sessionFile);
			const rebuilt = reopened.buildSessionContext().messages;
			expect(messageText(rebuilt[0])).toContain(COMPACTION_SUMMARY_PREFIX);
			expect(messageText(rebuilt[0])).toContain("PHOENIX-9");
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("Split Turn 双请求：切点落在长轮次中间的 assistant 时发两次独立摘要请求，截断超长 toolResult 并用 Turn Context 拼接", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const sessionManager = SessionManager.inMemory(workspace.cwd);

			// 第 1 轮（已完成历史）。
			sessionManager.appendMessage({
				role: "user",
				content: "历史轮次：确认项目使用 TypeScript。",
				timestamp: 1,
			});
			sessionManager.appendMessage(
				makeAssistantMessage([
					{ type: "text", text: "好的，已确认 TypeScript。" },
				]),
			);

			// 第 2 轮（单轮内多次工具调用，触发 Split Turn）。
			sessionManager.appendMessage({
				role: "user",
				content: "请读取大日志并修复 math.js。",
				timestamp: 2,
			});
			// 第 2 轮第 1 次 toolCall + 超长 toolResult（> 2000 字符，会被放入 turnPrefixMessages）。
			sessionManager.appendMessage(
				makeAssistantMessage(
					[
						{
							type: "toolCall",
							id: "call_big",
							name: "read",
							arguments: { path: "big.log" },
						},
					],
					"toolUse",
				),
			);
			sessionManager.appendMessage({
				role: "toolResult",
				toolCallId: "call_big",
				toolName: "read",
				content: [{ type: "text", text: "X".repeat(2600) }],
				isError: false,
				timestamp: 3,
			});
			// 第 2 轮第 2 次 toolCall + toolResult（让 keepRecentTokens 正好切在这次 assistant 上）。
			const keptAssistantId = sessionManager.appendMessage(
				makeAssistantMessage(
					[
						{
							type: "toolCall",
							id: "call_fix",
							name: "edit",
							arguments: { path: "math.js" },
						},
					],
					"toolUse",
				),
			);
			sessionManager.appendMessage({
				role: "toolResult",
				toolCallId: "call_fix",
				toolName: "edit",
				content: [{ type: "text", text: "已修改 math.js（尾部保留结果）。" }],
				isError: false,
				timestamp: 4,
			});

			const scripted = createScriptedStream([
				// 第 1 次摘要请求：总结已完成历史轮次。
				makeAssistantMessage([
					{ type: "text", text: "## Goal\n使用 TypeScript 维护项目。" },
				]),
				// 第 2 次摘要请求：单独总结当前轮前半段（TURN_PREFIX_SUMMARIZATION_PROMPT）。
				makeAssistantMessage([
					{
						type: "text",
						text: "## Original Request\n读取 big.log 并修复 math.js。",
					},
				]),
			]);

			const settingsManager = SettingsManager.inMemory({
				compaction: {
					enabled: true,
					reserveTokens: 1,
					// 足够小以落在第 2 轮第 2 次 assistant（keptAssistantId）之前、但绝不落在 toolResult 上。
					keepRecentTokens: 10,
				},
			});
			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: scripted.streamFn,
				settingsManager,
				sessionManager,
			});

			try {
				const result = await session.compact();

				// 切点必须精准落在第 2 次 assistant 上，绝不能落在 toolResult 上。
				expect(result.firstKeptEntryId).toBe(keptAssistantId);

				// 必须发出两次独立的摘要请求。
				expect(scripted.recordedContexts).toHaveLength(2);
				const firstReqText = messageText(
					scripted.recordedContexts[0]?.messages[0],
				);
				const secondReqText = messageText(
					scripted.recordedContexts[1]?.messages[0],
				);
				expect(firstReqText).toContain("历史轮次：确认项目使用 TypeScript");
				expect(secondReqText).toContain("## Original Request");
				// 超长 toolResult 必须被截断至 2000 字符并附带截断标记。
				expect(secondReqText).toContain("more characters truncated");

				// 最终摘要按官方格式用 **Turn Context (split turn):** 拼接两段结果。
				expect(result.summary).toContain("**Turn Context (split turn):**");
				expect(result.summary).toContain("使用 TypeScript 维护项目");
				expect(result.summary).toContain("读取 big.log 并修复 math.js");

				// 重建后的上下文：摘要 + 被切中的 assistant(call_fix) + 其后的 toolResult(call_fix)。
				expect(session.messages).toHaveLength(3);
				expect(session.messages[1]?.role).toBe("assistant");
				expect(session.messages[2]?.role).toBe("toolResult");
			} finally {
				session.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("连续二次压缩：第二次 compact() 自动将首次摘要放入 <previous-summary> 做增量更新", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const scripted = createScriptedStream([
				makeAssistantMessage([{ type: "text", text: "第 1 轮回复。" }]),
				makeAssistantMessage([{ type: "text", text: "第 2 轮回复。" }]),
				// 第一次压缩摘要。
				makeAssistantMessage([
					{ type: "text", text: "## Goal\n首次检查点：完成阶段一。" },
				]),
				// 第一次压缩后再聊两轮。
				makeAssistantMessage([{ type: "text", text: "第 3 轮回复。" }]),
				makeAssistantMessage([{ type: "text", text: "第 4 轮回复。" }]),
				// 第二次压缩摘要。
				makeAssistantMessage([
					{
						type: "text",
						text: "## Goal\n增量更新检查点：阶段一与阶段二均完成。",
					},
				]),
			]);

			const settingsManager = SettingsManager.inMemory({
				compaction: {
					enabled: true,
					reserveTokens: 1,
					// 让切点落在最近一轮的 user 消息上，触发常规增量压缩。
					keepRecentTokens: 3,
				},
			});
			const sessionManager = SessionManager.inMemory(workspace.cwd);
			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: scripted.streamFn,
				settingsManager,
				sessionManager,
			});

			try {
				await session.prompt("阶段一任务 A。");
				await session.prompt("阶段一任务 B。");
				await session.compact();

				await session.prompt("阶段二任务 C。");
				await session.prompt("阶段二任务 D。");
				const second = await session.compact();

				// 第 6 次请求是第二次压缩摘要，必须携带 <previous-summary> 标签与首次摘要正文。
				const secondCompactReq = messageText(
					scripted.recordedContexts[5]?.messages[0],
				);
				expect(secondCompactReq).toContain("<previous-summary>");
				expect(secondCompactReq).toContain("首次检查点：完成阶段一");
				expect(second.summary).toContain("增量更新检查点");
			} finally {
				session.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});
});
