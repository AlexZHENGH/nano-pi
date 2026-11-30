import type {
	Api,
	AssistantMessage,
	ChatApi,
	CompleteOptions,
	Context,
	FetchFunction,
	Model,
	ProviderAuth,
} from "./types.ts";

/** 通过 Models 发起调用时的可选参数，未传 apiKey 时由 provider.auth 解析。 */
export type ModelsCompleteOptions = {
	apiKey?: string;
	fetch?: FetchFunction;
};

/** 单个模型服务商的运行时单元，管理模型列表、鉴权和协议分发。 */
export type Provider = {
	readonly id: string;
	readonly name: string;
	readonly auth: ProviderAuth;
	getModels(): readonly Model[];
	complete(model: Model, context: Context, options: CompleteOptions): Promise<AssistantMessage>;
};

/** 创建 provider 所需的配置，api 可以是单一适配器或按协议名索引的映射表。 */
export type CreateProviderOptions = {
	id: string;
	name?: string;
	models: readonly Model[];
	api: ChatApi | Partial<Record<Api, ChatApi>>;
	auth: ProviderAuth;
};

/** 统一管理多个 provider 的模型查询与调用入口。 */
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
};

/** 判断传入的 api 是否为单个 ChatApi 实例，而非按协议名索引的映射表。 */
function isSingleChatApi(api: CreateProviderOptions["api"]): api is ChatApi {
	return typeof (api as ChatApi).complete === "function";
}

/**
 * 组装一个 provider，把模型列表、鉴权方式和协议适配器绑定在一起。
 * @param input provider 的标识、模型列表、适配器和鉴权配置。
 * @returns 可登记到 Models 的 provider 实例。
 */
export function createProvider(input: CreateProviderOptions): Provider {
	// 同时支持传入单个 ChatApi 或按 model.api 分发的映射表；空映射表在创建时直接报错。
	const single = isSingleChatApi(input.api) ? input.api : undefined;
	const byApi = isSingleChatApi(input.api) ? undefined : input.api;
	const registeredCount = single
		? 1
		: Object.values(byApi ?? {}).filter((entry) => entry !== undefined).length;
	if (registeredCount === 0) {
		throw new Error(`Provider ${input.id} 至少需要提供一个协议适配器。`);
	}

	const models = [...input.models];

	return {
		id: input.id,
		name: input.name ?? input.id,
		auth: input.auth,
		getModels: () => models,
		async complete(model, context, options) {
			const adapter = single ?? byApi?.[model.api];
			if (!adapter) {
				throw new Error(`Provider ${input.id} 不支持协议 "${model.api}"。`);
			}
			return adapter.complete(model, context, options);
		},
	};
}

/**
 * 创建统一管理多个 provider 的 Models 实例。
 * @returns 支持登记 provider、查找模型和按模型路由请求的入口对象。
 */
export function createModels(): Models {
	// 内部用 Map 按 provider.id 保存已登记的 provider，调用 complete() 时按 model.provider 路由并解析鉴权。
	const providers = new Map<string, Provider>();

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
			const provider = providers.get(model.provider);
			if (!provider) {
				throw new Error(`未找到已登记的 provider：${model.provider}。`);
			}

			// 显式传入的 apiKey 优先；未传时通过 provider.auth 解析，区分未配置（undefined）和免密钥（{ auth: {} }）。
			let apiKey = options?.apiKey;
			if (apiKey === undefined) {
				const resolved = await provider.auth.apiKey?.resolve();
				if (!resolved) {
					throw new Error(`Provider ${model.provider} 未配置可用的鉴权信息。`);
				}
				apiKey = resolved.auth.apiKey;
			}

			return provider.complete(model, context, {
				apiKey,
				fetch: options?.fetch,
			});
		},
	};
}
