import { createInterface } from "node:readline/promises";
import { Agent } from "nano-pi-agent-core";
import { createStockTool, observeToolAgent } from "../inventory/tool.ts";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import {
	createAdjustStockTool,
	createToolHooks,
	queueFollowUp,
} from "./control.ts";

const stockTable: Record<string, number> = {
	"KB-75": 12,
	"MOUSE-02": 0,
	"MONITOR-27": 4,
};

try {
	const { models, model } = readCompatibleModel(process.env);
	let readOnly = true;

	const hooks = createToolHooks({
		isReadOnly: () => readOnly,
		onAudit: (toolName, details) => {
			console.log(`[Audit] ${toolName} -> ${JSON.stringify(details)}`);
		},
	});

	const agent = new Agent({
		initialState: {
			systemPrompt:
				"你是简洁友好的仓库库存管理助手。查询库存用 lookup_stock，修改库存用 adjust_stock；若写操作被拦截，请如实说明原因。",
			model,
			tools: [
				createStockTool((sku) => stockTable[sku]),
				createAdjustStockTool((sku, delta) => {
					const current = stockTable[sku];
					if (current === undefined) return undefined;
					const next = current + delta;
					stockTable[sku] = next;
					return next;
				}),
			],
		},
		streamFn: models.streamSimple.bind(models),
		beforeToolCall: hooks.beforeToolCall,
		afterToolCall: hooks.afterToolCall,
	});

	console.log(
		"已启动基于 nano-pi-agent-core 的受控库存 Agent（默认开启只读模式）。",
	);
	console.log(
		"内置命令：/readonly on|off 切换写权限 · /followup <文本> 预排追问 · /quit 退出\n",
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
			if (input === "/readonly on") {
				readOnly = true;
				console.log("已开启只读模式（adjust_stock 将被拦截）。\n");
				continue;
			}
			if (input === "/readonly off") {
				readOnly = false;
				console.log("已关闭只读模式（允许 adjust_stock 修改库存）。\n");
				continue;
			}
			if (input.startsWith("/followup ")) {
				const text = input.slice("/followup ".length).trim();
				if (text) {
					queueFollowUp(agent, text);
					console.log(`已预排 followUp 消息：${text}\n`);
				}
				continue;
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
