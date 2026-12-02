import { createInterface } from "node:readline/promises";
import { Agent } from "nano-pi-agent-core";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { lookupStock } from "./stock.ts";
import { createStockTool, observeToolAgent } from "./tool.ts";

try {
	const { models, model } = readCompatibleModel(process.env);

	const agent = new Agent({
		initialState: {
			systemPrompt:
				"你是简洁友好的仓库库存助手。回答库存问题前必须先调用 lookup_stock 工具查询真实库存；若工具返回错误，请如实转告用户。",
			model,
			tools: [createStockTool(lookupStock)],
		},
		streamFn: models.streamSimple.bind(models),
	});

	console.log(
		"已启动基于 nano-pi-agent-core 的库存查询 Agent（已挂载 lookup_stock 工具）。",
	);
	console.log(
		"可尝试询问：KB-75、MOUSE-02、MONITOR-27 或不存在的 SKU（输入 /quit 退出）\n",
	);

	let printedAssistantHeader = false;
	const observer = observeToolAgent(agent, {
		onTextDelta: (delta) => {
			if (!printedAssistantHeader) {
				process.stdout.write("[Assistant] ");
				printedAssistantHeader = true;
			}
			process.stdout.write(delta);
		},
		onToolStart: (toolName, args) => {
			console.log(`[Tool Start] ${toolName}(${JSON.stringify(args)})`);
		},
		onToolEnd: (toolName, isError, resultText) => {
			const tag = isError ? "error" : "ok";
			console.log(`[Tool End] ${toolName} (${tag}) -> ${resultText}`);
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
				console.log("已退出。");
				break;
			}

			printedAssistantHeader = false;
			await agent.prompt(input);
			if (printedAssistantHeader) {
				process.stdout.write("\n");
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
