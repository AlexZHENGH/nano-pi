import { createInterface } from "node:readline/promises";
import { Agent } from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai";
import { createStockTool, observeToolAgent } from "../inventory/tool.ts";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import {
	createAdjustStockTool,
	createToolHooks,
	queueFollowUp,
} from "./control.ts";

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

	// 本地可变库存表，配合 /readonly on|off 演示 beforeToolCall 拦截写操作。
	const stock = new Map([
		["KB-75", 7],
		["MOUSE-02", 0],
	]);
	let readOnly = true;

	const hooks = createToolHooks({
		isReadOnly: () => readOnly,
		onAudit: (toolName) => {
			console.log(`[Audit] ${toolName} 已通过 afterToolCall 审计`);
		},
	});

	const agent = new Agent({
		initialState: {
			systemPrompt:
				"你是商品库存管理助手。查询库存用 lookup_stock，增减库存用 adjust_stock。若操作被系统策略拦截，请直接向用户说明原因。",
			model,
			tools: [
				createStockTool((sku) => stock.get(sku)),
				createAdjustStockTool((sku, delta) => {
					const current = stock.get(sku);
					if (current === undefined) return undefined;
					const next = Math.max(0, current + delta);
					stock.set(sku, next);
					return next;
				}),
			],
		},
		streamFn: models.streamSimple.bind(models),
		beforeToolCall: hooks.beforeToolCall,
		afterToolCall: hooks.afterToolCall,
	});

	console.log(
		"已启动受控库存管理 Agent（默认只读模式：允许 lookup_stock，拦截 adjust_stock）。",
	);
	console.log(
		"内置命令：/readonly on|off 切换只读 · /followup <文本> 预排追问 · /history · /reset · /quit\n",
	);

	// 记录光标是否停在一条未换行的 [Assistant] 流式输出行里，防止工具日志与助手文字粘在同一行。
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
			if (input === "/readonly on" || input === "/readonly off") {
				readOnly = input === "/readonly on";
				console.log(
					`已切换为${readOnly ? "只读模式（拦截 adjust_stock）" : "可写模式（放行 adjust_stock）"}。\n`,
				);
				continue;
			}
			if (input.startsWith("/followup ")) {
				const text = input.slice("/followup ".length).trim();
				if (text) {
					queueFollowUp(agent, text);
					console.log(
						`已排入追问队列：“${text}”（将在下一轮对话自然结束前自动执行）。\n`,
					);
				}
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
