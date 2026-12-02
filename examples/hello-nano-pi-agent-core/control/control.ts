import type {
	AfterToolCallContext,
	AfterToolCallResult,
	Agent,
	AgentTool,
	BeforeToolCallContext,
	BeforeToolCallResult,
} from "nano-pi-agent-core";
import { int, obj, str } from "nano-pi-schema";

/** 调整库存工具的 JSON Schema 参数定义。 */
export const AdjustStockArgs = obj({
	sku: str({ description: "要调整库存的商品编号，例如 KB-75" }),
	delta: int({ description: "库存增减件数，正数表示补货，负数表示出库" }),
});

/** 构造工具拦截与审计钩子所需的配置。 */
export type ToolHookOptions = {
	isReadOnly: () => boolean;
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

/** 把库存修改函数包装成写操作工具 `adjust_stock`，用于演示 `beforeToolCall` 拦截。 */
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

/** 创建只读拦截（`beforeToolCall`）与审计标记（`afterToolCall`）钩子。 */
export function createToolHooks(options: ToolHookOptions): ToolHooks {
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

/** 向运行中的 `Agent` 排入一条转向消息（`steer`）。 */
export function queueSteer(agent: Agent, text: string): void {
	agent.steer({ role: "user", content: text, timestamp: Date.now() });
}

/** 向 `Agent` 排入一条追问消息（`followUp`）。 */
export function queueFollowUp(agent: Agent, text: string): void {
	agent.followUp({ role: "user", content: text, timestamp: Date.now() });
}
