import { Agent, type AgentTool, type StreamFn } from "nano-pi-agent-core";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	createModels,
	createProvider,
	type Model,
	openAICompletionsApi,
} from "nano-pi-ai";
import { obj, str } from "nano-pi-schema";
import { ProcessTerminal, TuiAltScreen } from "nano-pi-tui";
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

/** 未配置 `.env` 时使用的本地脚本化流式 `StreamFn`。 */
function createLocalDemoStreamFn(): StreamFn {
	let callSeq = 0;
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		void (async () => {
			const last = context.messages.at(-1);
			if (last?.role === "toolResult") {
				const reply =
					"已通过 lookup_stock 核实：KB-75 当前库存为 12 件，随时可以发货。";
				let acc = "";
				const base: AssistantMessage = {
					role: "assistant",
					content: [],
					api: model.api,
					provider: model.provider,
					model: model.id,
					stopReason: "stop",
					timestamp: Date.now(),
				};
				stream.push({ type: "start", partial: base });
				stream.push({
					type: "text_start",
					contentIndex: 0,
					partial: { ...base, content: [{ type: "text", text: "" }] },
				});
				for (const ch of reply) {
					if (options?.signal?.aborted) {
						const aborted: AssistantMessage = {
							...base,
							content: [{ type: "text", text: acc }],
							stopReason: "aborted",
						};
						stream.push({ type: "error", reason: "aborted", error: aborted });
						return;
					}
					await new Promise((r) => setTimeout(r, 25));
					acc += ch;
					stream.push({
						type: "text_delta",
						contentIndex: 0,
						delta: ch,
						partial: { ...base, content: [{ type: "text", text: acc }] },
					});
				}
				const doneMsg: AssistantMessage = {
					...base,
					content: [{ type: "text", text: acc }],
				};
				stream.push({
					type: "text_end",
					contentIndex: 0,
					content: acc,
					partial: doneMsg,
				});
				stream.push({ type: "done", reason: "stop", message: doneMsg });
				return;
			}

			callSeq += 1;
			const toolCall = {
				type: "toolCall" as const,
				id: `demo-${callSeq}`,
				name: "lookup_stock",
				arguments: { sku: "KB-75" },
			};
			const msg: AssistantMessage = {
				role: "assistant",
				content: [toolCall],
				api: model.api,
				provider: model.provider,
				model: model.id,
				stopReason: "toolUse",
				timestamp: Date.now(),
			};
			stream.push({ type: "start", partial: { ...msg, content: [] } });
			stream.push({ type: "done", reason: "toolUse", message: msg });
		})();
		return stream;
	};
}

/** 优先连接 `.env` 中的兼容模型，未配置时回退本地演示模式。 */
function createCliAgent() {
	const baseUrl = process.env.NANO_PI_OPENAI_COMPAT_BASE_URL?.trim();
	const modelId = process.env.NANO_PI_OPENAI_COMPAT_MODEL?.trim();
	const apiKey = process.env.NANO_PI_OPENAI_COMPAT_API_KEY?.trim();

	if (baseUrl && modelId && apiKey) {
		const model: Model = {
			id: modelId,
			name: modelId,
			provider: "my-provider",
			api: "openai-completions",
			baseUrl: baseUrl.replace(/\/$/, ""),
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
		const models = createModels();
		models.setProvider(provider);
		return {
			agent: new Agent({
				initialState: {
					systemPrompt:
						"你是库存查询助手，请优先调用 lookup_stock 工具并用中文简洁作答。",
					model,
					tools: [lookupStockTool],
				},
				streamFn: models.streamSimple.bind(models),
			}),
			title: `nano-pi · 自研 Agent TUI（${modelId}）`,
		};
	}

	const demoModel: Model = {
		id: "local-demo",
		name: "local-demo",
		provider: "local",
		api: "openai-completions",
		baseUrl: "https://example.invalid/v1",
	};
	return {
		agent: new Agent({
			initialState: {
				systemPrompt: "你是库存查询助手。",
				model: demoModel,
				tools: [lookupStockTool],
			},
			streamFn: createLocalDemoStreamFn(),
		}),
		title: "nano-pi · 自研 Agent TUI（本地演示模式）",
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
