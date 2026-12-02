import { readCompatibleModel } from "../shared/compatible-model.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import { createProviderRuntime } from "../shared/runtime.ts";
import { runCodingTask } from "./coding-session.ts";

/** 裁剪过长的工具输出，保留前 6 行便于终端快速阅读。 */
function previewOutput(text: string): string {
	const lines = text.trim().split("\n");
	if (lines.length <= 6) return lines.join("\n");
	return `${lines.slice(0, 6).join("\n")}\n...（共 ${lines.length} 行）`;
}

async function main() {
	const { provider, model } = readCompatibleModel(process.env);
	const modelRuntime = await createProviderRuntime(provider);
	const workspace = createBuggyMathWorkspace();
	let printedAssistantHeader = false;

	try {
		const result = await runCodingTask({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			modelRuntime,
			model,
			prompt:
				"请先读取 math.js 与 math.test.js，修复 clamp() 的 bug，最后运行 node --test 验证。",
			onToolStart: (toolName, args) => {
				if (printedAssistantHeader) {
					process.stdout.write("\n");
					printedAssistantHeader = false;
				}
				console.log(`[Tool 输入] ${toolName} ${JSON.stringify(args)}`);
			},
			onToolEnd: (toolName, isError, output) => {
				const tag = isError ? "[Tool 报错]" : "[Tool 输出]";
				console.log(`${tag} ${toolName}:\n${previewOutput(output)}\n`);
			},
			onTextDelta: (delta) => {
				if (!printedAssistantHeader) {
					process.stdout.write("[Assistant] ");
					printedAssistantHeader = true;
				}
				process.stdout.write(delta);
			},
		});

		if (printedAssistantHeader) process.stdout.write("\n\n");
		console.log("--- 会话摘要 ---");
		console.log(`生效 thinkingLevel（项目覆盖全局）：${result.thinkingLevel}`);
		console.log(`启用内置工具：${result.toolNames.join(", ")}`);
		console.log(`实际工具调用链：${result.toolCalls.join(" -> ")}`);
		console.log("\n--- 工作区文件变更（清理临时目录前）---");
		console.log(workspace.formatFileDiff());
	} finally {
		workspace.cleanup();
	}
}

await main();
