/** 模型服务采用的 HTTP 协议标识，后续会扩展为多协议联合类型。 */
export type Api = "openai-completions";

/** 发请求时使用的模型元信息，同时记录所属服务商、协议和根地址。 */
export type Model = {
	id: string;
	api: Api;
	provider: string;
	baseUrl: string;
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

/** 单次模型调用的选项，支持覆盖 fetch 便于离线测试。 */
export type CompleteOptions = {
	apiKey: string;
	fetch?: FetchFunction;
};

/** 协议适配器接口，把统一消息类型转换成具体服务的 HTTP 请求与回复。 */
export type ChatApi = {
	complete(model: Model, context: Context, options: CompleteOptions): Promise<AssistantMessage>;
};
