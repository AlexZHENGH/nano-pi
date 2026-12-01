import {
	Agent,
	type AgentEvent,
	type AgentMessage,
	type AgentTool,
	type AgentToolResult,
} from "@earendil-works/pi-agent-core";
import {
	contentText,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { obj, str } from "@earendil-works/pi-schema";

const demoStock = new Map([
	["KB-75", 7],
	["MOUSE-02", 0],
]);

/** 网页工具演示返回的完整事件序列与最终状态快照。 */
export type AgentToolDemoResult = {
	prompt: string;
	eventTypes: AgentEvent["type"][];
	messages: AgentMessage[];
};

const demoPrompt = "请帮我查一下 KB-75 的可用库存。";

const DemoStockArgs = obj({
	sku: str({ description: "商品编号" }),
});

/** 短暂延迟，用来模拟交互式终端中的操作节奏。 */
function pause(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 在浏览器与终端环境中离线演示单次 `agent.prompt()` 触发的两个 Turn（工具执行 + 最终回复）。
 * 独立实现工具定义，保证在练习快照中也能直接运行演示。
 * @param writeLine 向终端追加一整行输出。
 * @param write 向终端追加不换行的文本增量。
 * @returns 本次运行记录到的所有事件类型及最终 `agent.state.messages`。
 */
export async function runAgentToolDemo(
	writeLine: (line: string) => void,
	write: (text: string) => void,
): Promise<AgentToolDemoResult> {
	const demoStockTool: AgentTool<typeof DemoStockArgs> = {
		name: "lookup_stock",
		label: "查询库存",
		description: "按 SKU 查询商品的可用库存件数。",
		parameters: DemoStockArgs,
		execute: async (_toolCallId, params) => {
			const quantity = demoStock.get(params.sku);
			if (quantity === undefined) {
				throw new Error(`未找到商品编号 ${params.sku}`);
			}
			const text = JSON.stringify({ sku: params.sku, quantity });
			return {
				content: [{ type: "text", text }],
				details: { sku: params.sku, quantity },
			};
		},
	};

	const faux = fauxProvider({
		tokensPerSecond: 60,
		tokenSize: { min: 1, max: 3 },
	});
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("lookup_stock", { sku: "KB-75" }, { id: "stock-1" }), {
			stopReason: "toolUse",
		}),
		(context) => {
			const last = context.messages.at(-1);
			if (last?.role !== "toolResult") {
				throw new Error("第二次模型请求缺少工具结果。");
			}
			const parsed = JSON.parse(contentText(last.content)) as {
				sku: string;
				quantity: number;
			};
			return fauxAssistantMessage(`商品 ${parsed.sku} 当前可用库存为 ${parsed.quantity} 件。`);
		},
	]);

	const models = createModels();
	models.setProvider(faux.provider);

	const agent = new Agent({
		initialState: {
			systemPrompt: "你是简洁的库存助手，回答保持在一句话以内。",
			model: faux.getModel(),
			tools: [demoStockTool],
		},
		streamFn: models.streamSimple.bind(models),
	});

	writeLine("已启动库存查询 Agent（已挂载 lookup_stock 工具）。");
	writeLine("");
	await pause(300);
	writeLine(`[User] ${demoPrompt}`);

	const eventTypes: AgentEvent["type"][] = [];
	// 记录是否已打印 [Assistant] 流式前缀，避免在纯工具调用阶段提前打印前缀，并在结束时按需补换行。
	let printingAssistant = false;
	const unsubscribe = agent.subscribe((event) => {
		eventTypes.push(event.type);
		if (event.type === "tool_execution_start") {
			writeLine(`[Tool Start] ${event.toolName} ${JSON.stringify(event.args)}`);
		} else if (event.type === "tool_execution_end") {
			const status = event.isError ? "error" : "ok";
			// 官方 AgentEvent 将 tool_execution_end.result 标为 any，运行时实际始终是 AgentToolResult；
			// 这里显式标出类型，既说明真实结构，也让后续访问 content 重新获得 TypeScript 类型检查。
			const result: AgentToolResult<unknown> | undefined = event.result;
			const resultText = contentText(result?.content ?? []);
			writeLine(`[Tool End] ${event.toolName} (${status})${resultText ? ` ${resultText}` : ""}`);
		} else if (
			event.type === "message_update" &&
			event.assistantMessageEvent.type === "text_delta"
		) {
			if (!printingAssistant) {
				write("[Assistant] ");
				printingAssistant = true;
			}
			write(event.assistantMessageEvent.delta);
		}
	});

	try {
		await agent.prompt(demoPrompt);
	} finally {
		unsubscribe();
	}

	if (printingAssistant) {
		writeLine("");
	}

	return {
		prompt: demoPrompt,
		eventTypes,
		messages: [...agent.state.messages],
	};
}
