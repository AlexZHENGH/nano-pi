import { createInterface } from "node:readline/promises";
import { Agent } from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { getStock } from "./stock.ts";
import { createStockTool, observeToolAgent } from "./tool.ts";

/** 统计当前会话历史中的消息条数摘要。 */
function formatHistorySummary(agent: Agent): string {
	const counts = { user: 0, assistant: 0, toolResult: 0, other: 0 };
	for (const message of agent.state.messages) {
		if (message.role === "user") counts.user += 1;
		else if (message.role === "assistant") counts.assistant += 1;
		else if (message.role === "toolResult") counts.toolResult += 1;
		else counts.other += 1;
	}
	return `当前共 ${agent.state.messages.length} 条消息（用户 ${counts.user}，助手 ${counts.assistant}，工具结果 ${counts.toolResult}，其他 ${counts.other}）。`;
}

try {
	const { provider, model } = readCompatibleModel(process.env);
	const models = createModels();
	models.setProvider(provider);

	const agent = new Agent({
		initialState: {
			systemPrompt:
				"你是商品库存助手。遇到具体商品编号（如 KB-75、MOUSE-02）的库存问题时，必须调用 lookup_stock 工具查询后再用简洁中文回答。",
			model,
			tools: [createStockTool(getStock)],
		},
		streamFn: models.streamSimple.bind(models),
	});

	console.log(
		"已启动库存查询 Agent（已挂载 lookup_stock 工具，可查 KB-75、MOUSE-02 或试探未知编号）。",
	);
	console.log(
		"内置命令：/history 查看消息条数 · /reset 清空历史 · /quit 退出\n",
	);

	// 记录当前光标是否停在一条尚未换行的 [Assistant] 流式输出行里：
	// - 带工具的对话可能先触发工具调用再输出文字，因此不能在 prompt() 前提前打印 [Assistant] 前缀；
	// - 若模型先说半句文字再调工具，工具开始前需先补换行，避免 [Tool Start] 粘在同一行末尾。
	let printingAssistant = false;
	const observer = observeToolAgent(agent, {
		onToolStart: (toolName, args) => {
			if (printingAssistant) {
				process.stdout.write("\n");
				printingAssistant = false;
			}
			console.log(`[Tool Start] ${toolName} ${JSON.stringify(args)}`);
		},
		onToolEnd: (toolName, isError, resultText) => {
			const status = isError ? "error" : "ok";
			console.log(
				`[Tool End] ${toolName} (${status})${resultText ? ` ${resultText}` : ""}`,
			);
		},
		onTextDelta: (delta) => {
			if (!printingAssistant) {
				process.stdout.write("[Assistant] ");
				printingAssistant = true;
			}
			process.stdout.write(delta);
		},
	});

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

			printingAssistant = false;
			await agent.prompt(input);
			if (printingAssistant) {
				process.stdout.write("\n");
				printingAssistant = false;
			}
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
