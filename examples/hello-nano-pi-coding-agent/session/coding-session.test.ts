import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createAgentSession,
	createEditTool,
	DefaultResourceLoader,
	SettingsManager,
} from "nano-pi-coding-agent";
import { describe, expect, it } from "vitest";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import {
	createScriptedStream,
	createTestModel,
	makeAssistantMessage,
} from "../shared/scripted-stream.ts";

describe("nano-pi-coding-agent 内置工具、两层配置与最小 AgentSession", () => {
	it.skip("SettingsManager 深度合并用户与项目配置，DefaultResourceLoader 注入 AGENTS.md", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			writeFileSync(
				join(workspace.agentDir, "settings.json"),
				JSON.stringify({
					defaultThinkingLevel: "low",
					compaction: { enabled: true, reserveTokens: 16384 },
				}),
				"utf8",
			);
			writeFileSync(
				join(workspace.cwd, ".pi", "settings.json"),
				JSON.stringify({
					defaultThinkingLevel: "high",
					compaction: { keepRecentTokens: 8000 },
				}),
				"utf8",
			);

			const settingsManager = SettingsManager.create(
				workspace.cwd,
				workspace.agentDir,
			);
			expect(settingsManager.getSettings().defaultThinkingLevel).toBe("high");
			expect(settingsManager.getCompactionSettings()).toEqual({
				enabled: true,
				reserveTokens: 16384,
				keepRecentTokens: 8000,
			});

			const resourceLoader = new DefaultResourceLoader({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				settingsManager,
			});
			await resourceLoader.reload();

			const { streamFn } = createScriptedStream([]);
			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn,
				settingsManager,
				resourceLoader,
			});

			expect(session.getActiveToolNames()).toEqual([
				"read",
				"bash",
				"edit",
				"write",
			]);
			expect(session.systemPrompt).toContain(
				"数学工具函数必须保持纯函数无副作用",
			);
			session.dispose();
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("edit 工具要求 oldText 精确且唯一匹配，0 处或多处匹配时拒绝修改", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const samplePath = join(workspace.cwd, "dup.txt");
			writeFileSync(samplePath, "alpha\nbeta\nalpha\n", "utf8");
			const editTool = createEditTool(workspace.cwd);

			await expect(
				editTool.execute("c1", {
					path: "dup.txt",
					oldText: "missing",
					newText: "gamma",
				}),
			).rejects.toThrow();

			await expect(
				editTool.execute("c2", {
					path: "dup.txt",
					oldText: "alpha",
					newText: "gamma",
				}),
			).rejects.toThrow();

			await editTool.execute("c3", {
				path: "dup.txt",
				oldText: "beta",
				newText: "BETA",
			});
			expect(readFileSync(samplePath, "utf8")).toBe("alpha\nBETA\nalpha\n");
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("createAgentSession() 驱动内置 read → edit → bash 修复 clamp() bug 并通过 node --test", async () => {
		const workspace = createBuggyMathWorkspace();
		const { streamFn } = createScriptedStream([
			makeAssistantMessage(
				[
					{
						type: "toolCall",
						id: "call_1",
						name: "read",
						arguments: { path: "math.js" },
					},
				],
				"toolUse",
			),
			makeAssistantMessage(
				[
					{
						type: "toolCall",
						id: "call_2",
						name: "edit",
						arguments: {
							path: "math.js",
							oldText: "if (value > max) return min;",
							newText: "if (value > max) return max;",
						},
					},
				],
				"toolUse",
			),
			makeAssistantMessage(
				[
					{
						type: "toolCall",
						id: "call_3",
						name: "bash",
						arguments: { command: "node --test" },
					},
				],
				"toolUse",
			),
			makeAssistantMessage([
				{
					type: "text",
					text: "已修复 math.js 中的上界 bug，node --test 全部通过。",
				},
			]),
		]);

		try {
			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn,
			});

			const calledTools: string[] = [];
			session.subscribe((event) => {
				if (event.type === "tool_execution_start") {
					calledTools.push(event.toolName);
				}
			});

			try {
				await session.prompt(
					"请检查并修复 math.js 中的 bug，并运行测试确认通过。",
				);
				expect(calledTools).toEqual(["read", "edit", "bash"]);
				expect(readFileSync(join(workspace.cwd, "math.js"), "utf8")).toContain(
					"if (value > max) return max;",
				);
				expect(session.getLastAssistantText()).toContain("全部通过");
			} finally {
				session.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});
});
