import { createInterface } from "node:readline/promises";
import { Agent } from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { observeAgent } from "./prompt.ts";

/** 统计当前对话历史中的消息角色摘要。 */
function formatHistorySummary(agent: Agent): string {
	const counts = { user: 0, assistant: 0, other: 0 };
	for (const message of agent.state.messages) {
		if (message.role === "user") counts.user += 1;
		else if (message.role === "assistant") counts.assistant += 1;
		else counts.other += 1;
	}
	return `当前共 ${agent.state.messages.length} 条消息（用户 ${counts.user} 条，助手 ${counts.assistant} 条，其他 ${counts.other} 条）。`;
}

try {
	const { provider, model } = readCompatibleModel(process.env);
	const models = createModels();
	models.setProvider(provider);

	const agent = new Agent({
		initialState: {
			systemPrompt: "你是简洁友好的中文助手，回答尽量保持在两句话以内。",
			model,
		},
		streamFn: models.streamSimple.bind(models),
	});

	console.log("已启动多轮对话 Agent（会自动记住上下文并逐段流式输出）。");
	console.log(
		"内置命令：/history 查看消息条数 · /reset 清空历史 · /quit 退出\n",
	);

	// 会话启动时只订阅一次事件流，循环内直接调用 agent.prompt()，退出时统一取消订阅。
	const observer = observeAgent(agent, (delta) => process.stdout.write(delta));
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		while (true) {
			let input: string;
			try {
				input = (await rl.question("[User] ")).trim();
			} catch {
				break;
			}
			if (!input) continue;
			if (input === "/quit") {
				console.log("已退出对话。");
				break;
			}
			if (input === "/reset") {
				agent.reset();
				console.log("已清空对话历史。\n");
				continue;
			}
			if (input === "/history") {
				console.log(`${formatHistorySummary(agent)}\n`);
				continue;
			}

			process.stdout.write("[Assistant] ");
			await agent.prompt(input);
			process.stdout.write("\n");
			if (agent.state.errorMessage) {
				console.error(`[Error] ${agent.state.errorMessage}`);
			}
			console.log("");
		}
	} finally {
		observer.unsubscribe();
		rl.close();
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
