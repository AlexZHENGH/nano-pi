import type {
	Agent,
	AgentEvent,
	AgentTool,
	AgentToolResult,
} from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import { obj, str } from "@earendil-works/pi-schema";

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
};

/** 订阅带工具执行的 `Agent` 时的可选回调集合。 */
export type ToolAgentCallbacks = {
	onTextDelta?: (delta: string) => void;
	onToolStart?: (toolName: string, args: unknown) => void;
	onToolEnd?: (toolName: string, isError: boolean, resultText: string) => void;
};

/** 挂在带工具的 `Agent` 上的长期事件观察器。 */
export type ToolAgentObserver = {
	/** 订阅期间收到的所有事件类型，按触发顺序排列。 */
	eventTypes: AgentEvent["type"][];
	/** 已完成执行的工具调用摘要列表。 */
	executions: ToolExecutionRecord[];
	/** 每条助手消息的完整文本列表（跳过纯工具调用消息）。 */
	replies: string[];
	/** 解除事件订阅。 */
	unsubscribe: () => void;
};

/**
 * 把本地库存查询函数包装成 `pi-agent-core` 可自动调用的 `AgentTool`。
 * 参数类型由 `AgentTool<typeof StockArgs>` 根据 `StockArgs` 自动推导为 `{ sku: string }`。
 * @param lookupStock 按 SKU 读取可用件数的函数；返回 `undefined` 表示未登记。
 * @returns 可挂入 `agent.state.tools` 的工具定义。
 */
export function createStockTool(
	lookupStock: (sku: string) => number | undefined,
): AgentTool<typeof StockArgs> {
	// 1. 返回一个 AgentTool<typeof StockArgs> 对象，name 为 "lookup_stock"，label 为 "查询库存"，
	//    description 说明按 SKU 查库存，parameters 为 StockArgs。
	// 2. 在 execute(_toolCallId, params) 中调用 lookupStock(params.sku)：
	//    - 若结果为 undefined，直接 throw new Error(`未找到商品编号 ${params.sku}`)（由 Agent 捕获并转为 isError: true）；
	//    - 否则返回 { content: [{ type: "text", text: JSON.stringify({ sku: params.sku, quantity }) }], details: { sku: params.sku, quantity } }。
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

/**
 * 订阅带工具的 `Agent` 事件流，同时跟踪文本增量与工具执行生命周期。
 * 与单次 `agent.prompt()` 解耦：调用方在会话开始时订阅一次，退出时统一调用 `unsubscribe()`。
 * @param agent 已配置好模型、`streamFn` 和 `tools` 的 `Agent` 实例。
 * @param callbacks 文本增量与工具起止的可选回调。
 * @returns 包含事件记录、工具执行列表、文本回复列表与 `unsubscribe()` 的观察器。
 */
export function observeToolAgent(
	agent: Agent,
	callbacks: ToolAgentCallbacks = {},
): ToolAgentObserver {
	// 1. 准备 eventTypes、executions、replies、currentReply，以及按 toolCallId 暂存 args 的 Map。
	const eventTypes: AgentEvent["type"][] = [];
	const executions: ToolExecutionRecord[] = [];
	const replies: string[] = [];
	const pendingArgs = new Map<string, unknown>();
	let currentReply = "";

	// 2. 调用 agent.subscribe() 注册一次监听器：
	//    - 每收到事件就把 event.type 写入 eventTypes；
	//    - message_update 且 text_delta 时累加 currentReply 并调用 callbacks.onTextDelta?.(delta)；
	//    - message_end 且 assistant 且 currentReply 非空时写入 replies 并重置 currentReply；
	//    - tool_execution_start 时记录 args 并调用 callbacks.onToolStart?.(event.toolName, event.args)；
	//    - tool_execution_end 时先把 any 类型的 event.result 显式标为 AgentToolResult<unknown> | undefined，
	//      再用 contentText(result?.content ?? []) 提取工具结果或错误文本，
	//      写入 executions（含 toolCallId、toolName、args、isError）并调用 callbacks.onToolEnd?.(event.toolName, event.isError, resultText)。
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
		if (event.type === "tool_execution_end") {
			const args = pendingArgs.get(event.toolCallId);
			pendingArgs.delete(event.toolCallId);
			// 官方 AgentEvent 将 tool_execution_end.result 标为 any，运行时实际始终是 AgentToolResult；
			// 这里显式标出类型，既说明真实结构，也让后续访问 content 重新获得 TypeScript 类型检查。
			const result: AgentToolResult<unknown> | undefined = event.result;
			const resultText = contentText(result?.content ?? []);
			executions.push({
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args,
				isError: event.isError,
			});
			callbacks.onToolEnd?.(event.toolName, event.isError, resultText);
		}
	});

	// 3. 返回 { eventTypes, executions, replies, unsubscribe }。
	return { eventTypes, executions, replies, unsubscribe };
}
