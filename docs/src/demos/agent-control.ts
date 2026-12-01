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
import { int, obj, str } from "@earendil-works/pi-schema";

/** 网页控制演示返回的结果快照。 */
export type AgentControlDemoResult = {
	eventTypes: AgentEvent["type"][];
	auditLogs: { toolName: string; details: Record<string, unknown> }[];
	messages: AgentMessage[];
};

const demoStock = new Map([
	["KB-75", 7],
	["MOUSE-02", 0],
]);

const LookupArgs = obj({ sku: str({ description: "商品编号" }) });
const AdjustArgs = obj({
	sku: str({ description: "商品编号" }),
	delta: int({ description: "增减件数" }),
});

/** 短暂延迟，用来模拟交互式终端中的操作节奏。 */
function pause(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 离线演示只读模式拦截写操作、结果审计和 followUp 自动追问的完整过程。
 * @param writeLine 向终端追加一整行输出。
 * @param write 向终端追加不换行的文本增量。
 * @returns 事件序列、审计记录和最终 `agent.state.messages`。
 */
export async function runAgentControlDemo(
	writeLine: (line: string) => void,
	write: (text: string) => void,
): Promise<AgentControlDemoResult> {
	const lookupTool: AgentTool<typeof LookupArgs> = {
		name: "lookup_stock",
		label: "查询库存",
		description: "按 SKU 查询库存。",
		parameters: LookupArgs,
		execute: async (_id, params) => {
			const quantity = demoStock.get(params.sku);
			if (quantity === undefined) throw new Error(`未找到商品编号 ${params.sku}`);
			return {
				content: [{ type: "text", text: JSON.stringify({ sku: params.sku, quantity }) }],
				details: { sku: params.sku, quantity },
			};
		},
	};

	const adjustTool: AgentTool<typeof AdjustArgs> = {
		name: "adjust_stock",
		label: "调整库存",
		description: "按 SKU 增减库存（写操作）。",
		parameters: AdjustArgs,
		execute: async (_id, params) => {
			const current = demoStock.get(params.sku);
			if (current === undefined) throw new Error(`未找到商品编号 ${params.sku}`);
			const next = current + params.delta;
			return {
				content: [{ type: "text", text: JSON.stringify({ sku: params.sku, quantity: next }) }],
				details: { sku: params.sku, quantity: next },
			};
		},
	};

	const faux = fauxProvider({
		tokensPerSecond: 60,
		tokenSize: { min: 1, max: 3 },
	});
	faux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("adjust_stock", { sku: "KB-75", delta: 5 }, { id: "adj-1" }),
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage(fauxToolCall("lookup_stock", { sku: "KB-75" }, { id: "stock-1" }), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("只读模式下无法为 KB-75 补货；当前可用库存为 7 件。"),
		fauxAssistantMessage("状态总结：KB-75 库存充足，暂不需要紧急补货。"),
	]);

	const models = createModels();
	models.setProvider(faux.provider);

	const auditLogs: { toolName: string; details: Record<string, unknown> }[] = [];
	const agent = new Agent({
		initialState: {
			systemPrompt: "你是受控库存助手，回答保持在一句话以内。",
			model: faux.getModel(),
			tools: [lookupTool, adjustTool],
		},
		streamFn: models.streamSimple.bind(models),
		beforeToolCall: async ({ toolCall }) => {
			if (toolCall.name === "adjust_stock") {
				return { block: true, reason: "当前处于只读模式，禁止修改库存。" };
			}
			return undefined;
		},
		afterToolCall: async ({ toolCall, result, isError }) => {
			if (isError) return undefined;
			const base =
				typeof result.details === "object" && result.details !== null
					? (result.details as Record<string, unknown>)
					: {};
			const details = { ...base, audited: true };
			auditLogs.push({ toolName: toolCall.name, details });
			writeLine(`[Audit] ${toolCall.name} 已通过 afterToolCall 审计`);
			return { details };
		},
	});

	writeLine("已启动受控库存管理 Agent（默认只读模式：允许 lookup_stock，拦截 adjust_stock）。");
	writeLine("");
	await pause(250);
	const followUpText = "顺便给一句库存状态总结。";
	agent.followUp({ role: "user", content: followUpText, timestamp: Date.now() });
	writeLine(`[Follow-Up Queued] ${followUpText}`);
	await pause(250);

	const prompt = "帮我把 KB-75 补货 5 件，再查一下当前库存。";
	writeLine(`[User] ${prompt}`);

	const eventTypes: AgentEvent["type"][] = [];
	// 记录光标是否停在一条未换行的 [Assistant] 流式输出行里，防止后续事件或追问回复粘在同一行。
	let printingAssistant = false;
	const unsubscribe = agent.subscribe((event) => {
		eventTypes.push(event.type);
		if (event.type === "tool_execution_start") {
			if (printingAssistant) {
				writeLine("");
				printingAssistant = false;
			}
			writeLine(`[Tool Start] ${event.toolName} ${JSON.stringify(event.args)}`);
		} else if (event.type === "tool_execution_end") {
			const status = event.isError ? "error" : "ok";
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
		} else if (event.type === "message_end" && event.message.role === "assistant") {
			if (printingAssistant) {
				writeLine("");
				printingAssistant = false;
			}
		} else if (
			event.type === "message_end" &&
			event.message.role === "user" &&
			contentText(event.message.content) === followUpText
		) {
			writeLine(`[Follow-Up] ${followUpText}`);
		}
	});

	try {
		await agent.prompt(prompt);
	} finally {
		unsubscribe();
	}

	return {
		eventTypes,
		auditLogs,
		messages: [...agent.state.messages],
	};
}
