import type {
	Agent,
	AgentEvent,
	AgentTool,
	AgentToolResult,
} from "nano-pi-agent-core";
import { contentText } from "nano-pi-ai";
import { obj, str } from "nano-pi-schema";

/** 库存查询工具的 JSON Schema 参数定义。 */
export const StockArgs = obj({
	sku: str({ description: "要查询库存的商品编号，例如 KB-75 或 MOUSE-02" }),
});

/** 单次工具执行的摘要记录。 */
export type ToolExecutionRecord = {
	toolCallId: string;
	toolName: string;
	args: unknown;
	isError: boolean;
	details: unknown;
};

/** 订阅带工具执行的 `Agent` 时的可选回调集合。 */
export type ToolAgentCallbacks = {
	onTextDelta?: (delta: string) => void;
	onToolStart?: (toolName: string, args: unknown) => void;
	onToolUpdate?: (
		toolName: string,
		partialResult: AgentToolResult<unknown>,
	) => void;
	onToolEnd?: (toolName: string, isError: boolean, resultText: string) => void;
};

/** 挂在带工具的 `Agent` 上的长期事件观察器。 */
export type ToolAgentObserver = {
	eventTypes: AgentEvent["type"][];
	executions: ToolExecutionRecord[];
	replies: string[];
	unsubscribe: () => void;
};

/**
 * 把本地库存查询函数包装成 `nano-pi-agent-core` 的 `AgentTool`。
 * 参数类型由 `AgentTool<typeof StockArgs>` 根据 `nano-pi-schema` 自动推导为 `{ sku: string }`。
 */
export function createStockTool(
	lookupStock: (sku: string) => number | undefined,
): AgentTool<typeof StockArgs> {
	return {
		name: "lookup_stock",
		label: "查询库存",
		description: "按 SKU 查询商品的可用库存件数。",
		parameters: StockArgs,
		execute: async (_toolCallId, params) => {
			const quantity = lookupStock(params.sku);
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
}

/** 订阅带工具的 `Agent` 事件流，同时跟踪文本增量、工具进度与工具起止生命周期。 */
export function observeToolAgent(
	agent: Agent,
	callbacks: ToolAgentCallbacks = {},
): ToolAgentObserver {
	const eventTypes: AgentEvent["type"][] = [];
	const executions: ToolExecutionRecord[] = [];
	const replies: string[] = [];
	const pendingArgs = new Map<string, unknown>();
	let currentReply = "";

	const unsubscribe = agent.subscribe((event) => {
		eventTypes.push(event.type);
		if (
			event.type === "message_update" &&
			event.assistantMessageEvent.type === "text_delta"
		) {
			currentReply += event.assistantMessageEvent.delta;
			callbacks.onTextDelta?.(event.assistantMessageEvent.delta);
			return;
		}
		if (event.type === "message_end" && event.message.role === "assistant") {
			if (currentReply) {
				replies.push(currentReply);
				currentReply = "";
			}
			return;
		}
		if (event.type === "tool_execution_start") {
			pendingArgs.set(event.toolCallId, event.args);
			callbacks.onToolStart?.(event.toolName, event.args);
			return;
		}
		if (event.type === "tool_execution_update") {
			callbacks.onToolUpdate?.(event.toolName, event.partialResult);
			return;
		}
		if (event.type === "tool_execution_end") {
			const args = pendingArgs.get(event.toolCallId);
			pendingArgs.delete(event.toolCallId);
			const resultText = contentText(event.result.content);
			executions.push({
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args,
				isError: event.isError,
				details: event.result.details,
			});
			callbacks.onToolEnd?.(event.toolName, event.isError, resultText);
		}
	});

	return { eventTypes, executions, replies, unsubscribe };
}
