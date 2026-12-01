import type {
	AfterToolCallContext,
	AfterToolCallResult,
	Agent,
	AgentTool,
	BeforeToolCallContext,
	BeforeToolCallResult,
} from "@earendil-works/pi-agent-core";
import { int, obj, str } from "@earendil-works/pi-schema";

/** 调整库存工具的 JSON Schema 参数定义。 */
export const AdjustStockArgs = obj({
	sku: str({ description: "要调整库存的商品编号，例如 KB-75" }),
	delta: int({ description: "库存增减件数，正数表示补货，负数表示出库" }),
});

/** 构造工具拦截与审计钩子所需的配置。 */
export type ToolHookOptions = {
	/** 动态返回当前是否处于只读模式；为 `true` 时阻止 `adjust_stock` 执行。 */
	isReadOnly: () => boolean;
	/** 工具执行成功并打上审计标记后的可选通知回调。 */
	onAudit?: (toolName: string, details: Record<string, unknown>) => void;
};

/** 可直接传给 `new Agent({ ... })` 的工具前后钩子集合。 */
export type ToolHooks = {
	beforeToolCall: (
		context: BeforeToolCallContext,
	) => Promise<BeforeToolCallResult | undefined>;
	afterToolCall: (
		context: AfterToolCallContext,
	) => Promise<AfterToolCallResult | undefined>;
};

/**
 * 把库存修改函数包装成写操作工具 `adjust_stock`，用于演示 `beforeToolCall` 的权限拦截。
 * @param adjustStock 按 SKU 增减库存并返回更新后的件数；未登记的 SKU 返回 `undefined`。
 * @returns 可挂入 `agent.state.tools` 的写操作工具定义。
 */
export function createAdjustStockTool(
	adjustStock: (sku: string, delta: number) => number | undefined,
): AgentTool<typeof AdjustStockArgs> {
	return {
		name: "adjust_stock",
		label: "调整库存",
		description: "按 SKU 增减商品库存件数（写操作，需非只读模式）。",
		parameters: AdjustStockArgs,
		execute: async (_toolCallId, params) => {
			const nextQuantity = adjustStock(params.sku, params.delta);
			if (nextQuantity === undefined) {
				throw new Error(`未找到商品编号 ${params.sku}`);
			}
			const text = JSON.stringify({
				sku: params.sku,
				delta: params.delta,
				quantity: nextQuantity,
			});
			return {
				content: [{ type: "text", text }],
				details: {
					sku: params.sku,
					delta: params.delta,
					quantity: nextQuantity,
				},
			};
		},
	};
}

/**
 * 创建 `beforeToolCall` 与 `afterToolCall` 钩子：
 * - `beforeToolCall`：只读模式下拦截 `adjust_stock`，阻止 `execute()` 运行并返回拒绝原因；
 * - `afterToolCall`：工具成功执行后，在 `details` 中合并 `audited: true` 标记并触发 `onAudit`。
 * @param options 只读状态判断与审计回调配置。
 * @returns 包含 `beforeToolCall` 与 `afterToolCall` 的钩子对象。
 */
export function createToolHooks(options: ToolHookOptions): ToolHooks {
	// 1. beforeToolCall({ toolCall }):
	//    若 toolCall.name === "adjust_stock" 且 options.isReadOnly() 为 true，
	//    返回 { block: true, reason: "当前处于只读模式，禁止修改库存。" }；否则返回 undefined 放行。
	// 2. afterToolCall({ toolCall, result, isError }):
	//    若 isError 为 true，返回 undefined 保持原错误；
	//    否则把原有 details（若为普通对象）与 { audited: true } 合并，调用 options.onAudit?.(toolCall.name, details)，并返回 { details }。
	return {
		beforeToolCall: async ({ toolCall }) => {
			if (toolCall.name === "adjust_stock" && options.isReadOnly()) {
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
			options.onAudit?.(toolCall.name, details);
			return { details };
		},
	};
}

/**
 * 向运行中的 `Agent` 排入一条 steering（插话）消息。
 * `Agent` 会在当前工具 Turn 结束后立刻注入这条消息，在下一轮模型请求中优先处理。
 * @param agent 目标 `Agent` 实例。
 * @param text 要插入的用户指令文本。
 */
export function queueSteer(agent: Agent, text: string): void {
	// 构造一条标准 UserMessage（role: "user", content: text, timestamp: Date.now()）并调用 agent.steer(...)。
	agent.steer({ role: "user", content: text, timestamp: Date.now() });
}

/**
 * 向 `Agent` 排入一条 follow-up（追问）消息。
 * 只有当 `Agent` 完成全部工具调用且没有待处理的 steering 消息、原本即将结束运行时，才会取出并继续下一轮。
 * @param agent 目标 `Agent` 实例。
 * @param text 追问的用户文本。
 */
export function queueFollowUp(agent: Agent, text: string): void {
	// 构造一条标准 UserMessage（role: "user", content: text, timestamp: Date.now()）并调用 agent.followUp(...)。
	agent.followUp({ role: "user", content: text, timestamp: Date.now() });
}
