import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contentText, type TextContent } from "nano-pi-ai";
import { createAgentSession } from "nano-pi-coding-agent";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { createBuggyMathWorkspace, formatFileDiff } from "../shared/fixture.ts";

/** 从工具执行结果提取纯文本预览，保持终端日志简洁。 */
function previewResult(
	content: readonly TextContent[],
	maxChars = 160,
): string {
	const text = contentText(content).replace(/\s+/g, " ").trim();
	if (!text) return "(无输出)";
	return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

async function main() {
	const { model, streamFn } = readCompatibleModel(process.env);
	const workspace = createBuggyMathWorkspace();
	const mathPath = join(workspace.cwd, "math.js");
	const beforeContent = readFileSync(mathPath, "utf8");

	try {
		const { session } = await createAgentSession({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			model,
			streamFn,
		});

		const prompt =
			"请阅读 math.js 和 math.test.js，找出并修复 clamp() 的 bug，运行 `node --test` 验证通过后简洁汇报。";
		console.log("正在运行 nano-pi-coding-agent 会话...\n");
		console.log(`[User]\n${prompt}\n`);

		session.subscribe((event) => {
			if (event.type === "tool_execution_start") {
				console.log(
					`[Tool 调用] ${event.toolName} ${JSON.stringify(event.args)}`,
				);
			} else if (event.type === "tool_execution_end") {
				const status = event.isError ? "失败" : "成功";
				console.log(
					`[Tool 输出 · ${status}] ${event.toolName}: ${previewResult(event.result.content)}\n`,
				);
			}
		});

		try {
			await session.prompt(prompt);
			const afterContent = readFileSync(mathPath, "utf8");
			console.log(`[Assistant]\n${session.getLastAssistantText() ?? ""}\n`);
			console.log("--- math.js 修改对比 ---");
			console.log(formatFileDiff("math.js", beforeContent, afterContent));
		} finally {
			session.dispose();
		}
	} finally {
		workspace.cleanup();
	}
}

await main();
