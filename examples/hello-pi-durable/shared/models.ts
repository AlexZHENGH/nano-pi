import type { Model } from "@earendil-works/pi-ai";
import {
	stream as openAICompletionsStream,
	streamSimple as openAICompletionsStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import {
	createModels,
	createProvider,
	type MutableModels,
} from "@earendil-works/pi-ai/models";
import {
	type FauxProviderHandle,
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxProvider,
	type RegisterFauxProviderOptions,
} from "@earendil-works/pi-ai/providers/faux";
import type {
	EntryRecord,
	LiveState,
	ModelRef,
} from "@earendil-works/pi-durable";

/** 构造持久化 Harness 所需的模型集合配置。 */
export type DurableModelsOptions = {
	/** 为 true 时从本地 `.env` 读取 `NANO_PI_OPENAI_COMPAT_*` 连接真实 API；默认 false 使用离线 Faux 模型。 */
	readonly live?: boolean;
	/** 离线模式下预设的脚本化回复序列；省略时提供一条兜底回复。 */
	readonly responses?: readonly FauxResponseStep[];
	/** 传递给离线 `fauxProvider()` 的可选参数（例如 `tokensPerSecond`、`tokenSize` 用于流式分块仿真）。 */
	readonly fauxOptions?: RegisterFauxProviderOptions;
};

/** 创建好的模型运行时句柄，同时返回供 `AgentChange.model` 使用的 `modelRef`。 */
export type DurableModelsHandle = {
	readonly models: MutableModels;
	readonly modelRef: ModelRef;
	readonly mode: "faux" | "live";
	/** 仅在离线模式下存在，便于测试动态追加或检查脚本化回复。 */
	readonly faux?: FauxProviderHandle;
};

/**
 * 为 `pi-durable` 示例创建模型集合：默认离线 Faux，传入 `live: true` 时连接 OpenAI 兼容 API。
 */
export function createDurableModels(
	options: DurableModelsOptions = {},
): DurableModelsHandle {
	const models = createModels();

	// 真实模型模式：从根目录 `.env` 读取 OpenAI 兼容端点与模型名
	if (options.live) {
		const baseUrl = process.env.NANO_PI_OPENAI_COMPAT_BASE_URL?.trim();
		const modelId = process.env.NANO_PI_OPENAI_COMPAT_MODEL?.trim();
		const apiKey = process.env.NANO_PI_OPENAI_COMPAT_API_KEY?.trim() ?? "";

		if (!baseUrl || !modelId) {
			throw new Error(
				"已启用 --live，但未配置 NANO_PI_OPENAI_COMPAT_BASE_URL 或 NANO_PI_OPENAI_COMPAT_MODEL。请在根目录 .env 中填写，或去掉 --live 使用离线模式。",
			);
		}

		const liveModel: Model<"openai-completions"> = {
			id: modelId,
			name: modelId,
			api: "openai-completions",
			provider: "openai-compat",
			baseUrl,
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128_000,
			maxTokens: 4_096,
		};

		const provider = createProvider<"openai-completions">({
			id: liveModel.provider,
			name: "OpenAI Compatible",
			baseUrl,
			auth: {
				apiKey: {
					name: "NANO_PI_OPENAI_COMPAT_API_KEY",
					resolve: async () => ({
						auth: { apiKey, baseUrl },
						source: "NANO_PI_OPENAI_COMPAT_API_KEY",
					}),
				},
			},
			models: [liveModel],
			api: {
				stream: openAICompletionsStream,
				streamSimple: openAICompletionsStreamSimple,
			},
		});

		models.setProvider(provider);
		return {
			models,
			modelRef: { provider: liveModel.provider, modelId: liveModel.id },
			mode: "live",
		};
	}

	// 离线默认模式：注册 Faux Provider 并装入脚本化回复，确保零配置确定性运行
	const faux = fauxProvider(options.fauxOptions);
	const responses =
		options.responses && options.responses.length > 0
			? [...options.responses]
			: [fauxAssistantMessage("已收到，正在处理。")];
	faux.setResponses(responses);
	models.setProvider(faux.provider);

	const model = faux.getModel();
	return {
		models,
		modelRef: { provider: model.provider, modelId: model.id },
		mode: "faux",
		faux,
	};
}

/**
 * 从 `pi.assistant` 条目中提取拼接后的纯文本回答，便于 CLI 展示与测试断言。
 */
export function extractAssistantText(entry: EntryRecord | undefined): string {
	const firstMessage = entry?.model?.[0];
	if (!firstMessage || firstMessage.role !== "assistant") {
		return "";
	}
	return firstMessage.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text",
		)
		.map((block) => block.text)
		.join("");
}

/**
 * 从 `pi.assistant` 条目中提取拼接后的思考文本（若模型输出了 `thinking` 块）。
 */
export function extractAssistantThinking(
	entry: EntryRecord | undefined,
): string {
	const firstMessage = entry?.model?.[0];
	if (!firstMessage || firstMessage.role !== "assistant") {
		return "";
	}
	return firstMessage.content
		.filter(
			(block): block is { type: "thinking"; thinking: string } =>
				block.type === "thinking",
		)
		.map((block) => block.thinking)
		.join("");
}

/**
 * 从 `pi.live` 文档的 `generation.message` 快照中提取当前已流式生成的纯文本。
 */
export function extractLiveGenerationText(live: LiveState | undefined): string {
	const content = live?.generation?.message?.content;
	if (!Array.isArray(content)) {
		return "";
	}
	return content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text",
		)
		.map((block) => block.text)
		.join("");
}

/**
 * 从 `pi.live` 文档的 `generation.message` 快照中提取当前已流式生成的思考文本。
 */
export function extractLiveGenerationThinking(
	live: LiveState | undefined,
): string {
	const content = live?.generation?.message?.content;
	if (!Array.isArray(content)) {
		return "";
	}
	return content
		.filter(
			(block): block is { type: "thinking"; thinking: string } =>
				block.type === "thinking",
		)
		.map((block) => block.thinking)
		.join("");
}
