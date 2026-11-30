/** 模型服务采用的 HTTP 协议标识。 */
export type Api = "openai-completions" | "openai-responses" | "ollama-chat";

/** 发请求时使用的模型元信息，同时记录所属服务商、协议、根地址和可选规格。 */
export type Model<TApi extends Api = Api> = {
	id: string;
	api: TApi;
	provider: string;
	baseUrl: string;
	name?: string;
	contextWindow?: number;
	maxTokens?: number;
};

/** 助手回复中的文本内容块，后续可扩展工具调用等内容块。 */
export type TextContent = {
	type: "text";
	text: string;
};

/** 助手回复中的思考内容块，用于承载推理模型的思考过程。 */
export type ThinkingContent = {
	type: "thinking";
	thinking: string;
};

/** 发给模型的用户消息，时间用毫秒表示。 */
export type UserMessage = {
	role: "user";
	content: string;
	timestamp: number;
};

/** 模型结束生成的停止原因。 */
export type StopReason = "stop" | "length" | "toolUse" | "error";

/** 模型返回的完整助手消息，附带产生它的模型与协议元信息。 */
export type AssistantMessage = {
	role: "assistant";
	content: (TextContent | ThinkingContent)[];
	api: Api;
	provider: string;
	model: string;
	stopReason: StopReason;
	timestamp: number;
};

/** 对话上下文中的消息联合类型，后续会加入 toolResult 等角色。 */
export type Message = UserMessage | AssistantMessage;

/** 调用模型时附带的系统提示和消息记录。 */
export type Context = {
	systemPrompt?: string;
	messages: Message[];
};

/** 可注入的 HTTP 请求实现，默认使用全局 fetch。 */
export type FetchFunction = typeof globalThis.fetch;

/** 单次模型调用的选项；本地免密钥服务可省略 apiKey，fetch 可用于离线测试注入。 */
export type CompleteOptions = {
	apiKey?: string;
	fetch?: FetchFunction;
};

/** 协议适配器接口，把统一消息类型转换成具体服务的 HTTP 请求与回复。 */
export type ChatApi = {
	complete(model: Model, context: Context, options: CompleteOptions): Promise<AssistantMessage>;
};

/**
 * 单次请求解析出的鉴权载荷。
 * 官方 pi-ai 还会在这里放自定义请求头（headers）和按凭据覆盖的服务地址（baseUrl），目前只保留 apiKey。
 */
export type ModelAuth = {
	apiKey?: string;
};

/**
 * 鉴权解析结果，把请求凭据与诊断元信息分开。
 * 官方 pi-ai 还会在这里附带凭据来源标签（source，供界面展示）和服务商级环境覆盖（env）。
 */
export type AuthResult = {
	auth: ModelAuth;
};

/**
 * 基于 API 密钥的 provider 鉴权配置，负责展示名称与延迟解析凭据。
 * 官方 pi-ai 还会在这里提供无副作用的可用性检查（check），方便选模界面判断服务商是否已配置。
 */
export type ApiKeyAuth = {
	name: string;
	resolve(): Promise<AuthResult | undefined>;
};

/**
 * provider 持有的鉴权方式，用于区分不同的鉴权机制。
 * 官方 pi-ai 还会在这里并列支持 OAuth 登录与刷新流程（oauth），目前只实现 apiKey 通道。
 */
export type ProviderAuth = {
	apiKey?: ApiKeyAuth;
};
