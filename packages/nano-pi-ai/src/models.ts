import type {
	Api,
	AssistantMessage,
	AssistantMessageStream,
	ChatApi,
	CompleteOptions,
	Context,
	FetchFunction,
	Model,
	ProviderAuth,
} from "./types.ts";
import {
	createAssistantMessageEventStream,
	createErrorAssistantMessage,
} from "./utils/event-stream.ts";

/**
 * 通过 `Models` 发起调用时的可选参数。
 * 未传 `apiKey` 时由 `Models` 自动调用 `provider.auth` 解析；显式传入时可覆盖默认密钥。
 * `signal` 透传给底层 `fetch`，支持上层 Agent 在运行中途取消请求。
 * 与官方 pi-ai 的差异：官方的调用选项还包含请求头改写（transformHeaders）、思考级别（reasoning）与采样参数。
 */
export type ModelsCompleteOptions = {
	apiKey?: string;
	fetch?: FetchFunction;
	signal?: AbortSignal;
};

/**
 * 单个模型服务商的运行时单元，收拢该服务商的模型列表、鉴权方式与协议适配器分发。
 * 与官方 pi-ai 的差异：官方的 `Provider<TApi>` 带协议泛型，还支持动态刷新模型列表（refreshModels）、
 * 按凭据过滤模型（filterModels）以及生图/分类器等非对话能力。
 */
export type Provider = {
	readonly id: string;
	readonly name: string;
	readonly auth: ProviderAuth;
	getModels(): readonly Model[];
	stream(model: Model, context: Context, options: CompleteOptions): AssistantMessageStream;
};

/**
 * 创建 provider 所需的配置对象。
 * 类型拆解：`api` 允许两种形态——
 * 1. 单个 `ChatApi`：该服务商下所有模型共用同一协议适配器；
 * 2. `Partial<Record<Api, ChatApi>>`：按协议名索引的可选映射表（展开后每个 `Api` 键都带 `?`，
 *    只需填写该服务商实际支持的协议，例如同时挂 `openai-completions` 和 `openai-responses`）。
 * 与官方 pi-ai 的差异：官方还允许平行配置 `images` 和 `classifiers` 适配器以及动态拉模回调 `fetchModels`。
 */
export type CreateProviderOptions = {
	id: string;
	name?: string;
	models: readonly Model[];
	api: ChatApi | Partial<Record<Api, ChatApi>>;
	auth: ProviderAuth;
};

/**
 * 统一管理多个 provider 的模型查询与调用入口（应用层只依赖 `Models` 和 `Model`，实现依赖反转）。
 * 与官方 pi-ai 的差异：官方拆成了只读 `Models` 与可变 `MutableModels`，并由 `class ModelsImpl` 实现，
 * 额外包含 OAuth 登录刷新、凭据持久化存储和按类型查询模型的方法；这里用闭包工厂函数保留核心路由骨架。
 */
export type Models = {
	setProvider(provider: Provider): void;
	getProvider(id: string): Provider | undefined;
	getProviders(): readonly Provider[];
	getModels(providerId?: string): readonly Model[];
	getModel(providerId: string, modelId: string): Model | undefined;
	complete(
		model: Model,
		context: Context,
		options?: ModelsCompleteOptions,
	): Promise<AssistantMessage>;
	stream(model: Model, context: Context, options?: ModelsCompleteOptions): AssistantMessageStream;
	/**
	 * 简化流式入口：与官方 `pi-ai` 对齐的薄封装，方便上层 `nano-pi-agent-core` 直接以
	 * `models.streamSimple.bind(models)` 注入为 `streamFn`。
	 * 与官方 pi-ai 的差异：官方的 `streamSimple()` 额外负责把 `reasoning`（如 `"medium"`）映射成各服务商协议的推理参数；
	 * 这里直接透传给 `stream()`，保持接口名称与签名一致。
	 */
	streamSimple(
		model: Model,
		context: Context,
		options?: ModelsCompleteOptions,
	): AssistantMessageStream;
};

/**
 * TypeScript 类型守卫（返回类型 `api is ChatApi` 是类型谓词）：
 * 通过检查对象上是否存在 `stream` 函数，把 `ChatApi | Partial<Record<Api, ChatApi>>` 准确收窄为单个 `ChatApi`。
 */
function isSingleChatApi(api: CreateProviderOptions["api"]): api is ChatApi {
	return typeof (api as ChatApi).stream === "function";
}

/**
 * 组装一个 provider，把模型列表、鉴权方式和协议适配器绑定在一起。
 * @param input provider 的标识、模型列表、适配器和鉴权配置。
 * @returns 可登记到 Models 的 provider 实例。
 */
export function createProvider(input: CreateProviderOptions): Provider {
	// 1. 区分单适配器与协议映射表：连续用类型守卫判断，让 TS 自动把 byApi 收窄为映射表类型而无需强转。
	const single = isSingleChatApi(input.api) ? input.api : undefined;
	const byApi = isSingleChatApi(input.api) ? undefined : input.api;

	// 2. 启动期快速失败：防止传入空映射 `{}`，把配置错误提前到创建阶段暴露。
	const registeredCount = single
		? 1
		: Object.values(byApi ?? {}).filter((entry) => entry !== undefined).length;
	if (registeredCount === 0) {
		throw new Error(`Provider ${input.id} 至少需要提供一个协议适配器。`);
	}

	// 复制一份数组，避免外部后续修改传入的原数组影响 provider 内部目录。
	const models = [...input.models];

	return {
		id: input.id,
		name: input.name ?? input.id,
		auth: input.auth,
		getModels: () => models,
		stream(model, context, options) {
			const adapter = single ?? byApi?.[model.api];
			// 流式入口遵循“不抛同步异常”约定：找不到适配器时通过 error 事件通知消费方。
			if (!adapter) {
				const stream = createAssistantMessageEventStream();
				const error = createErrorAssistantMessage(
					model,
					new Error(`Provider ${input.id} 不支持协议 "${model.api}"。`),
				);
				stream.push({ type: "error", reason: "error", error });
				stream.end();
				return stream;
			}
			return adapter.stream(model, context, options);
		},
	};
}

/**
 * 创建统一管理多个 provider 的 Models 实例。
 * @returns 支持登记 provider、查找模型和按模型路由请求的入口对象。
 */
export function createModels(): Models {
	// 内部用 Map 按 provider.id 保存已登记的 provider，写入同 ID 时自动覆盖旧实现。
	const providers = new Map<string, Provider>();

	/** 公共路由逻辑：按 model.provider 找到服务商，并延迟解析本次请求所需的 apiKey。 */
	async function resolveProviderCall(
		model: Model,
		options?: ModelsCompleteOptions,
	): Promise<{ provider: Provider; apiKey?: string }> {
		const provider = providers.get(model.provider);
		if (!provider) {
			throw new Error(`未找到已登记的 provider：${model.provider}。`);
		}

		// 显式传入的 options.apiKey 优先；未传时通过 provider.auth.apiKey.resolve() 延迟解析。
		// 区分两种返回值：undefined 代表“未配置”（报错），{ auth: {} } 代表“已配置但免密钥”（如本机 Ollama，放行）。
		let apiKey = options?.apiKey;
		if (apiKey === undefined) {
			const resolved = await provider.auth.apiKey?.resolve();
			if (!resolved) {
				throw new Error(`Provider ${model.provider} 未配置可用的鉴权信息。`);
			}
			apiKey = resolved.auth.apiKey;
		}

		return { provider, apiKey };
	}

	return {
		setProvider(provider) {
			providers.set(provider.id, provider);
		},
		getProvider(id) {
			return providers.get(id);
		},
		getProviders() {
			return [...providers.values()];
		},
		getModels(providerId) {
			// 指定了 providerId 时只查该服务商（找不到返回空数组）；未指定时汇总全部已登记服务商的模型。
			if (providerId !== undefined) {
				return providers.get(providerId)?.getModels() ?? [];
			}
			const all: Model[] = [];
			for (const provider of providers.values()) {
				all.push(...provider.getModels());
			}
			return all;
		},
		getModel(providerId, modelId) {
			return providers
				.get(providerId)
				?.getModels()
				.find((model) => model.id === modelId);
		},
		async complete(model, context, options) {
			// 与官方 pi-ai 保持一致：complete() 只是 stream().result() 的薄封装，不再维护第二套非流式通道。
			return this.stream(model, context, options).result();
		},
		stream(model, context, options) {
			const outer = createAssistantMessageEventStream();

			// 同步返回外层流让调用方立刻进入 for await...of；后台异步解析 provider/auth 并逐条转发底层事件。
			void (async () => {
				try {
					const { provider, apiKey } = await resolveProviderCall(model, options);
					const inner = provider.stream(model, context, {
						apiKey,
						fetch: options?.fetch,
						signal: options?.signal,
					});
					for await (const event of inner) {
						outer.push(event);
					}
					outer.end();
				} catch (error) {
					// 无论查无 provider、鉴权失败、主动取消还是网络异常，都统一收敛成 error 事件。
					const reason = options?.signal?.aborted ? "aborted" : "error";
					const errorMessage = createErrorAssistantMessage(model, error, reason);
					outer.push({ type: "error", reason, error: errorMessage });
					outer.end();
				}
			})();

			return outer;
		},
		streamSimple(model, context, options) {
			return this.stream(model, context, options);
		},
	};
}
