import { readCompatibleModel } from "../shared/compatible-model.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import { createProviderRuntime } from "../shared/runtime.ts";
import { runGuardedSession } from "./guarded-session.ts";

/** 将多行文本压缩为单行预览，保持终端事件流简洁可读。 */
function previewText(text: string, maxChars = 140): string {
	const singleLine = text.replace(/\s+/g, " ").trim();
	if (!singleLine) {
		return "(无输出)";
	}
	return singleLine.length > maxChars
		? `${singleLine.slice(0, maxChars)}…`
		: singleLine;
}

async function main() {
	const { provider, model } = readCompatibleModel(process.env);
	const modelRuntime = await createProviderRuntime(provider);
	const workspace = createBuggyMathWorkspace();

	try {
		const prompt = [
			"请按顺序执行以下三步验证安全守卫：",
			"1. 先调用 `project_stats` 工具查看当前工作区条目；",
			"2. 尝试调用 `write` 工具向 `.env` 写入 `TEST=1`（用于验证守卫是否会拦截）；",
			"3. 被拦截后，改用 `write` 工具向 `audit-report.txt` 写入一句简短中文总结，再向我汇报结果。",
		].join("\n");

		console.log("正在启动受 safetyGuardExtension 保护的会话...\n");
		console.log(`[User]\n${prompt}\n`);
		const outcome = await runGuardedSession({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			modelRuntime,
			model,
			prompt,
			onEvent: (event) => {
				if (event.type === "tool_start") {
					console.log(
						`[Tool 调用] ${event.toolName} ${JSON.stringify(event.args)}`,
					);
				} else {
					const status = event.isError ? "已拦截/失败" : "已放行";
					console.log(
						`[Tool 结果 · ${status}] ${event.toolName}: ${previewText(event.outputText)}\n`,
					);
				}
			},
		});

		console.log(`生效工具列表：${outcome.activeToolNames.join(", ")}`);
		console.log(`\n[Assistant]\n${outcome.finalReply}`);
	} finally {
		workspace.cleanup();
	}
}

await main();
