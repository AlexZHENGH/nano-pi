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

/**
 * 组装一个 provider，把模型列表、鉴权方式和协议适配器绑定在一起。
 * @param input provider 的标识、模型列表、适配器和鉴权配置。
 * @returns 可登记到 Models 的 provider 实例。
 */
export function createProvider(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	input: CreateProviderOptions,
): Provider {
	// 同时支持传入单个 ChatApi 或按 model.api 分发的映射表；空映射表在创建时直接报错。
	// TODO: 校验 api 配置并返回实现了 getModels() 与 complete() 的 Provider。
	throw new Error("请先在 nano-pi-ai 中完成 createProvider()。");
}

/**
 * 创建统一管理多个 provider 的 Models 实例。
 * @returns 支持登记 provider、查找模型和按模型路由请求的入口对象。
 */
export function createModels(): Models {
	// 内部用 Map 按 provider.id 保存已登记的 provider，调用 complete() 时按 model.provider 路由并解析鉴权。
	// TODO: 实现 setProvider、getProvider、getProviders、getModels、getModel 和 complete。
	throw new Error("请先在 nano-pi-ai 中完成 createModels()。");
}
