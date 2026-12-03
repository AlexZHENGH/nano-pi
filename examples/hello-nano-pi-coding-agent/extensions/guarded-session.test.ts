import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { contentText } from "nano-pi-ai";
import {
	createAgentSession,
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
import safetyGuardExtension from "./safety-guard.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));

describe("nano-pi-coding-agent 扩展系统（ExtensionAPI、tool_call 拦截与 ctx.ui）", () => {
	it.skip("内存扩展工厂 + excludeTools：挂载自定义工具、静态裁剪内置工具并拦截危险调用", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const settingsManager = SettingsManager.inMemory();
			const resourceLoader = new DefaultResourceLoader({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				settingsManager,
				extensionFactories: [safetyGuardExtension],
			});
			await resourceLoader.reload();

			const scripted = createScriptedStream([
				// 第 1 次：依次尝试危险 bash、受保护 .env 编辑，以及安全的自定义工具 project_stats。
				makeAssistantMessage(
					[
						{
							type: "toolCall",
							id: "call_rm",
							name: "bash",
							arguments: { command: "rm -rf /tmp/nano-pi-demo" },
						},
						{
							type: "toolCall",
							id: "call_env",
							name: "edit",
							arguments: {
								path: ".env",
								oldText: "A=1",
								newText: "A=2",
							},
						},
						{
							type: "toolCall",
							id: "call_stats",
							name: "project_stats",
							arguments: { includeHidden: false },
						},
					],
					"toolUse",
				),
				makeAssistantMessage([
					{
						type: "text",
						text: "危险命令与 .env 编辑均被拦截，已通过 project_stats 获取目录信息。",
					},
				]),
			]);

			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: scripted.streamFn,
				settingsManager,
				resourceLoader,
				excludeTools: ["write"],
			});

			const toolResults = new Map<string, { isError: boolean; text: string }>();
			const unsubscribe = session.subscribe((event) => {
				if (event.type === "tool_execution_end") {
					toolResults.set(event.toolCallId, {
						isError: event.isError,
						text: contentText(event.result.content),
					});
				}
			});

			try {
				// 静态裁剪生效：write 被移除，自定义工具 project_stats 已加入。
				const activeTools = session.getActiveToolNames();
				expect(activeTools).not.toContain("write");
				expect(activeTools).toContain("project_stats");
				expect(session.systemPrompt).toContain("project_stats");

				await session.prompt("先检查项目文件，再测试守卫是否生效。");

				// 危险 bash 与 .env 编辑被 tool_call 守卫拦截。
				expect(toolResults.get("call_rm")?.isError).toBe(true);
				expect(toolResults.get("call_rm")?.text).toContain("rm -rf");
				expect(toolResults.get("call_env")?.isError).toBe(true);
				expect(toolResults.get("call_env")?.text).toContain("受保护敏感路径");

				// 自定义只读工具 project_stats 正常执行并返回工作区条目。
				expect(toolResults.get("call_stats")?.isError).toBe(false);
				expect(toolResults.get("call_stats")?.text).toContain("math.js");
			} finally {
				unsubscribe();
				session.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("磁盘动态加载 + bindExtensions()：无头模式静默跳过，绑定 uiContext 后触发 session_start 状态栏与通知", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const settingsManager = SettingsManager.inMemory();
			const resourceLoader = new DefaultResourceLoader({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				settingsManager,
				additionalExtensionPaths: [
					join(currentDir, "safety-guard.ts"),
					join(currentDir, "session-banner.ts"),
				],
			});
			await resourceLoader.reload();

			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: createScriptedStream([]).streamFn,
				settingsManager,
				resourceLoader,
			});

			try {
				// 从磁盘加载的扩展同样能注册 project_stats。
				expect(session.getActiveToolNames()).toContain("project_stats");

				// 1. 无头模式（未传 uiContext）：hasUI === false，静默跳过不抛错。
				await session.bindExtensions();
				expect(session.extensionRunner.createContext().hasUI).toBe(false);

				// 2. 绑定宿主 UI 上下文后，session_start 收到 hasUI === true 并调用 setStatus / notify。
				const statuses: Array<{ key: string; text: string | undefined }> = [];
				const notifications: Array<{ message: string; type?: string }> = [];
				await session.bindExtensions({
					uiContext: {
						setStatus(key, text) {
							statuses.push({ key, text });
						},
						notify(message, type) {
							notifications.push({ message, type });
						},
					},
				});

				expect(session.extensionRunner.createContext().hasUI).toBe(true);
				expect(statuses).toEqual([
					{ key: "nano-pi", text: "nano-pi 守卫已启用" },
				]);
				expect(notifications).toHaveLength(1);
				expect(notifications[0]?.message).toContain("安全守卫已启用");
			} finally {
				session.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});
});
