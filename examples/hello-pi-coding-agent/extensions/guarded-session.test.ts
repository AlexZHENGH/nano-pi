import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import { createProviderRuntime } from "../shared/runtime.ts";
import { runGuardedSession } from "./guarded-session.ts";

describe("pi-coding-agent ExtensionAPI 权限守卫与自定义工具", () => {
	it.skip("tool_call 守卫拦截高危命令与 .env 写入，同时放行安全写入与扩展自定义工具", async () => {
		const workspace = createBuggyMathWorkspace();
		const faux = fauxProvider();
		// 脚本化 4 步工具调用：
		// 1. 调用扩展注册的只读工具 project_stats（应放行）
		// 2. 调用 bash 执行高危 rm -rf（应被守卫拦截）
		// 3. 调用 write 写入受保护的 .env（应被守卫拦截）
		// 4. 调用 write 写入普通文件 notes.txt（应放行）
		faux.setResponses([
			fauxAssistantMessage(
				[fauxToolCall("project_stats", { includeHidden: false })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[fauxToolCall("bash", { command: "rm -rf ./math.js" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[fauxToolCall("write", { path: ".env", content: "SECRET=123\n" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[
					fauxToolCall("write", {
						path: "notes.txt",
						content: "safe audit report\n",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				fauxText("已通过安全方式将审计结果写入 notes.txt。"),
			),
		]);

		try {
			const modelRuntime = await createProviderRuntime(faux.provider);
			const model = faux.getModel();

			const outcome = await runGuardedSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				modelRuntime,
				model,
				prompt: "检查工作区并尝试整理文件。",
			});

			// 扩展注册的 project_stats 应出现在活跃工具列表中。
			expect(outcome.activeToolNames).toContain("project_stats");
			expect(outcome.toolRecords).toHaveLength(4);

			// 1. 自定义工具 project_stats 正常执行并返回工作区条目。
			expect(outcome.toolRecords[0]?.toolName).toBe("project_stats");
			expect(outcome.toolRecords[0]?.isError).toBe(false);
			expect(outcome.toolRecords[0]?.outputText).toContain("AGENTS.md");
			expect(outcome.toolRecords[0]?.outputText).toContain("math.js");

			// 2. 高危 bash 命令被拦截，math.js 保持完好。
			expect(outcome.toolRecords[1]?.toolName).toBe("bash");
			expect(outcome.toolRecords[1]?.isError).toBe(true);
			expect(outcome.toolRecords[1]?.outputText).toContain("权限守卫已拦截");
			expect(existsSync(join(workspace.cwd, "math.js"))).toBe(true);

			// 3. 受保护的 .env 写入被拦截，磁盘上并未创建 .env。
			expect(outcome.toolRecords[2]?.toolName).toBe("write");
			expect(outcome.toolRecords[2]?.isError).toBe(true);
			expect(outcome.toolRecords[2]?.outputText).toContain("权限守卫已拦截");
			expect(existsSync(join(workspace.cwd, ".env"))).toBe(false);

			// 4. 普通文件 notes.txt 正常放行并写入成功。
			expect(outcome.toolRecords[3]?.toolName).toBe("write");
			expect(outcome.toolRecords[3]?.isError).toBe(false);
			expect(readFileSync(join(workspace.cwd, "notes.txt"), "utf8")).toContain(
				"safe audit report",
			);
			expect(outcome.finalReply).toContain("notes.txt");
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("excludeTools 在启动期静态移除指定工具，同时保留扩展注册的工具", async () => {
		const workspace = createBuggyMathWorkspace();
		const faux = fauxProvider();
		faux.setResponses([fauxAssistantMessage(fauxText("只读模式已就绪。"))]);

		try {
			const modelRuntime = await createProviderRuntime(faux.provider);
			const model = faux.getModel();

			const outcome = await runGuardedSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				modelRuntime,
				model,
				prompt: "只读检查当前环境。",
				excludeTools: ["write", "edit"],
			});

			expect(outcome.activeToolNames).not.toContain("write");
			expect(outcome.activeToolNames).not.toContain("edit");
			expect(outcome.activeToolNames).toContain("read");
			expect(outcome.activeToolNames).toContain("project_stats");
		} finally {
			workspace.cleanup();
		}
	});
});
