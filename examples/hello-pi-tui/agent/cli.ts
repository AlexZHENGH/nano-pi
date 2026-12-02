import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import {
	createModels,
	createProvider,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	type Model,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { obj, str } from "@earendil-works/pi-schema";
import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { createAgentTui } from "./agent-tui.ts";

const STOCK_TABLE: Record<string, number> = {
	"KB-75": 12,
	"MOUSE-02": 34,
	"MONITOR-27": 5,
};

const StockArgs = obj({
	sku: str({ description: "商品编号，例如 KB-75、MOUSE-02 或 MONITOR-27" }),
});

/** 支持中断与进度上报的演示库存查询工具。 */
const lookupStockTool: AgentTool<typeof StockArgs> = {
	name: "lookup_stock",
	label: "查询库存",
	description: "按 SKU 查询商品可用库存件数。",
	parameters: StockArgs,
	execute: async (_toolCallId, params, signal, onUpdate) => {
		onUpdate?.({
			content: [{ type: "text", text: `正在查询 ${params.sku}...` }],
			details: { sku: params.sku },
		});
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(resolve, 600);
			signal?.addEventListener(
				"abort",
				() => {
					clearTimeout(timer);
					reject(new Error("工具查询已中止"));
				},
				{ once: true },
			);
		});
		const qty = STOCK_TABLE[params.sku];
		if (qty === undefined) {
			throw new Error(`未找到商品 ${params.sku}`);
		}
		return {
			content: [{ type: "text", text: `${params.sku} 库存 ${qty} 件` }],
			details: { sku: params.sku, quantity: qty },
		};
	},
};

/**
 * 优先读取 `.env` 中的 `NANO_PI_OPENAI_COMPAT_*` 连接真实模型；
 * 未配置时自动回退到本地演示模型，确保零配置运行 `pnpm dev` 也能体验完整流程。
 */
function createCliAgent() {
	const baseUrl = process.env.NANO_PI_OPENAI_COMPAT_BASE_URL?.trim();
	const modelId = process.env.NANO_PI_OPENAI_COMPAT_MODEL?.trim();
	const apiKey = process.env.NANO_PI_OPENAI_COMPAT_API_KEY?.trim();

	const models = createModels();

	if (baseUrl && modelId && apiKey) {
		const model: Model<"openai-completions"> = {
			id: modelId,
			name: modelId,
			provider: "my-provider",
			api: "openai-completions",
			baseUrl: baseUrl.replace(/\/$/, ""),
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 8192,
			maxTokens: 512,
		};
		const provider = createProvider({
			id: model.provider,
			models: [model],
			api: openAICompletionsApi(),
			auth: {
				apiKey: {
					name: "nano-pi",
					resolve: async () => ({ auth: { apiKey } }),
				},
			},
		});
		models.setProvider(provider);
		const agent = new Agent({
			initialState: {
				systemPrompt:
					"你是库存查询助手，请优先调用 lookup_stock 工具并用中文简洁作答。",
				model,
				tools: [lookupStockTool],
			},
			streamFn: models.streamSimple.bind(models),
		});
		return {
			agent,
			title: `nano-pi · Agent TUI（${modelId}）`,
		};
	}

	let callSeq = 0;
	const faux = fauxProvider({
		tokensPerSecond: 60,
		tokenSize: { min: 2, max: 5 },
	});
	models.setProvider(faux.provider);

	const agent = new Agent({
		initialState: {
			systemPrompt: "你是库存查询助手。",
			model: faux.getModel(),
			tools: [lookupStockTool],
		},
		streamFn: (m, ctx, opts) => {
			faux.setResponses([
				(context) => {
					const last = context.messages.at(-1);
					if (last?.role === "toolResult") {
						return fauxAssistantMessage(
							"已通过 lookup_stock 核实：KB-75 当前库存为 12 件，随时可以发货。",
						);
					}
					callSeq += 1;
					return fauxAssistantMessage(
						fauxToolCall(
							"lookup_stock",
							{ sku: "KB-75" },
							{ id: `demo-${callSeq}` },
						),
						{ stopReason: "toolUse" },
					);
				},
			]);
			return models.streamSimple(m, ctx, opts);
		},
	});
	return {
		agent,
		title: "nano-pi · Agent TUI（本地演示模式）",
	};
}

const terminal = new ProcessTerminal();
const tui = new TuiAltScreen(terminal);
const { agent, title } = createCliAgent();

const app = createAgentTui(tui, agent, {
	title,
	onExit: () => {
		app.dispose();
		process.exit(0);
	},
});

tui.start();
