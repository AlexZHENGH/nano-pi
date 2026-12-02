import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import { createProviderRuntime } from "../shared/runtime.ts";
import { runCodingTask } from "./coding-session.ts";

describe("pi-coding-agent createAgentSession()、两层配置与内置编程工具", () => {
	it.skip("自动合并全局与项目 settings.json，将项目 AGENTS.md 注入系统提示词，并启用默认四件套工具", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			// 开启 reasoning: true，避免非推理模型把配置合并得到的 thinkingLevel 钳位成 "off"。
			const faux = fauxProvider({
				models: [{ id: "faux-1", reasoning: true }],
			});
			faux.setResponses([fauxAssistantMessage("已了解项目约定。")]);
			const modelRuntime = await createProviderRuntime(faux.provider);

			const result = await runCodingTask({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				modelRuntime,
				model: faux.getModel(),
				prompt: "确认一下你看到的项目约定。",
			});

			// 项目 .pi/settings.json 的 "medium" 应覆盖全局 agentDir/settings.json 的 "low"。
			expect(result.thinkingLevel).toBe("medium");
			// 项目根目录下 AGENTS.md 的内容应已自动拼入系统提示词。
			expect(result.systemPrompt).toContain(
				"数学工具函数必须保持纯函数无副作用",
			);
			// 默认内置四件套工具（read / bash / edit / write）均已就绪。
			expect(result.toolNames).toEqual(
				expect.arrayContaining(["read", "bash", "edit", "write"]),
			);
			expect(result.finalText).toBe("已了解项目约定。");
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("在本地示例项目中依次调用 read → edit → bash 修复 clamp() bug 并通过 node --test", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const faux = fauxProvider();
			faux.setResponses([
				fauxAssistantMessage(
					fauxToolCall("read", { path: "math.js" }, { id: "call-read" }),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(
					fauxToolCall(
						"edit",
						{
							path: "math.js",
							oldText:
								"\tif (value < min) return max;\n\tif (value > max) return min;",
							newText:
								"\tif (value < min) return min;\n\tif (value > max) return max;",
						},
						{ id: "call-edit" },
					),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(
					fauxToolCall("bash", { command: "node --test" }, { id: "call-bash" }),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(
					"已修复 math.js 中 clamp() 的边界返回值，并运行 node --test 全部通过。",
				),
			]);
			const modelRuntime = await createProviderRuntime(faux.provider);

			const result = await runCodingTask({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				modelRuntime,
				model: faux.getModel(),
				prompt:
					"请读取 math.js 修复 clamp 的边界 bug，并运行 node --test 验证。",
			});

			expect(result.toolCalls).toEqual(["read", "edit", "bash"]);
			expect(result.finalText).toContain("node --test");

			// 磁盘上的 math.js 已被内置 edit 工具真实修改。
			const fixedCode = readFileSync(join(workspace.cwd, "math.js"), "utf8");
			expect(fixedCode).toContain("if (value < min) return min;");
			expect(fixedCode).toContain("if (value > max) return max;");
		} finally {
			workspace.cleanup();
		}
	});
});
