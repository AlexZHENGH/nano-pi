/**
 * 模型服务采用的 HTTP 协议标识联合类型。
 * 与官方 pi-ai 的差异：官方定义了 `KnownApi | (string & {})` 以收录 Anthropic、Google、Bedrock 等十余种协议
 * 并允许自定义字符串；这里先列出当前实现的三种协议。
 */
export type Api = "openai-completions" | "openai-responses" | "ollama-chat";

/**
 * 单个模型的纯数据描述符，不含网络连接或密钥，只靠 `provider` 与 `api` 两个字符串与运行时松耦合。
 * 泛型说明：`<TApi extends Api = Api>` 是带默认值的泛型约束——不传类型参数时默认等于 `Model<Api>`，
 * 传入具体协议（如 `Model<"openai-responses">`）时可把 `api` 字段锁定为该字面量。
 * 与官方 pi-ai 的差异：官方的 `Model<TApi>` 还包含价格（cost）、多模态输入（input）、思考配置和兼容选项（compat），
 * 并用 `name`、`contextWindow`、`maxTokens` 作必填字段；这里将规格字段设为可选，便于手写最小示例。
 */
export type Model<TApi extends Api = Api> = {
	id: string;
	api: TApi;
	provider: string;
	baseUrl: string;
	name?: string;
	contextWindow?: number;
	maxTokens?: number;
};

/**
 * 助手回复中的文本内容块。
 * 为什么不直接存成 string：模型回复除了文字，后续还可能混排工具调用（ToolCall）或思考过程（ThinkingContent），
 * 用带 `type: "text"` 标签的块数组可以统一扩展。
 */
export type TextContent = {
	type: "text";
	text: string;
};

/**
 * 助手回复中的思考内容块，用于承载推理模型的思考过程。
 */
export type ThinkingContent = {
	type: "thinking";
	thinking: string;
};

/**
 * 发给模型的用户消息，时间用 Unix 毫秒时间戳表示。
 * 与官方 pi-ai 的差异：官方的 `content` 支持 `string | (TextContent | ImageContent)[]` 以携带图片，这里先只支持纯文本。
 */
export type UserMessage = {
	role: "user";
	content: string;
	timestamp: number;
};

/**
 * 模型结束本次生成的停止原因：
 * - `"stop"`：正常说完；
 * - `"length"`：达到输出长度上限被截断；
 * - `"toolUse"`：模型请求调用工具；
 * - `"error"`：请求或流式读取过程中发生错误。
 * 与官方 pi-ai 的差异：官方还包含 `"aborted"`（用户主动取消）和 `"deferred"`（异步批处理）。
 */
export type StopReason = "stop" | "length" | "toolUse" | "error";

/**
 * 模型返回的完整助手消息，附带产生它的模型与协议元信息。
 * 与官方 pi-ai 的差异：官方还记录 token 用量（usage）、服务端响应 ID（responseId）、原始停止原因（rawStopReason）
 * 与耗时（durationMs）；这里保留核心元信息与 `errorMessage`。
 */
export type AssistantMessage = {
	role: "assistant";
	content: (TextContent | ThinkingContent)[];
	api: Api;
	provider: string;
	model: string;
	stopReason: StopReason;
	errorMessage?: string;
	timestamp: number;
};

/**
 * 对话上下文中的消息辨别联合（Discriminated Union）。
 * 通过共同的字面量字段 `role` 区分成员：判断 `message.role === "user"` 后，TypeScript 会自动收窄另一分支为 `AssistantMessage`。
 * 与官方 pi-ai 的差异：官方还包含 `SystemMessage` 和 `ToolResultMessage`，工具结果消息会在后续课程加入。
 */
export type Message = UserMessage | AssistantMessage;

/**
 * 调用模型时传入的上下文，包含可选的系统提示词和按时间顺序排列的对话历史。
 * 与官方 pi-ai 的差异：官方还会在这里携带 `tools?: Tool[]`，并在进入 provider 前规范化为内部 `TranscriptContext`。
 */
export type Context = {
	systemPrompt?: string;
	messages: Message[];
};

/**
 * 可注入的 HTTP 请求函数类型，直接复用运行时全局 `fetch` 的签名。
 * 允许调用方在测试中传入本地假实现，而不必修改全局 `globalThis.fetch`。
 */
export type FetchFunction = typeof globalThis.fetch;

/**
 * 单次模型调用的选项。
 * `apiKey` 为可选，因为本机 Ollama 等免密钥服务不需要它；需要密钥的适配器会自行校验。
 * 与官方 pi-ai 的差异：官方的 `ProviderRequestOptions` / `StreamOptions` 还包含取消信号（signal）、超时、重试、
 * 自定义请求头（headers）和采样参数（temperature / maxTokens）等。
 */
export type CompleteOptions = {
	apiKey?: string;
	fetch?: FetchFunction;
};

/**
 * 流式回复过程中按顺序发出的事件辨别联合（以 `type` 字段区分事件种类）。
 * 类型拆解：`Exclude<StopReason, "error">` 表示从 `StopReason` 联合中剔除 `"error"`，
 * 展开结果为 `"stop" | "length" | "toolUse"`——保证 `done` 事件只表示正常结束，错误一律走 `error` 事件。
 * 与官方 pi-ai 的差异：官方还包含工具调用增量（`toolcall_*`）事件，会在后续工具调用课补齐。
 */
export type AssistantMessageEvent =
	| { type: "start"; partial: AssistantMessage }
	| { type: "thinking_start"; contentIndex: number; partial: AssistantMessage }
	| {
			type: "thinking_delta";
			contentIndex: number;
			delta: string;
			partial: AssistantMessage;
	  }
	| {
			type: "thinking_end";
			contentIndex: number;
			content: string;
			partial: AssistantMessage;
	  }
	| { type: "text_start"; contentIndex: number; partial: AssistantMessage }
	| {
			type: "text_delta";
			contentIndex: number;
			delta: string;
			partial: AssistantMessage;
	  }
	| {
			type: "text_end";
			contentIndex: number;
			content: string;
			partial: AssistantMessage;
	  }
	| {
			type: "done";
			reason: Exclude<StopReason, "error">;
			message: AssistantMessage;
	  }
	| { type: "error"; reason: "error"; error: AssistantMessage };

/**
 * 面向调用方的只读事件流接口：支持 `for await...of` 逐条读取事件，并用 `result()` 获取最终完整消息。
 * 与官方 pi-ai 的差异：官方直接用 `AssistantMessageEventStream` 类本身作为返回类型；
 * 这里额外抽象出一个只读类型有两个目的：
 * 1. 向调用方隐藏 `push()` 和 `end()` 两个内部写入方法，防止消费端误调；
 * 2. 让 `types.ts` 保持纯类型、不反向依赖 `utils/event-stream.ts`。
 */
export type AssistantMessageStream = AsyncIterable<AssistantMessageEvent> & {
	result(): Promise<AssistantMessage>;
};

/**
 * 对话协议适配器接口，负责把库内统一的 `Context` / `AssistantMessage` 与具体服务的 HTTP 协议互转。
 * 与官方 pi-ai 的差异：官方将这一层命名为 `ProviderStreams`，底层只提供流式 `stream()` / `streamSimple()`
 * （非流式 `complete()` 由上层包在 `stream().result()` 上）；这里同时保留 `complete()` 和 `stream()`，
 * 方便前期先独立学习非流式请求，再平滑过渡到流式解析。
 */
export type ChatApi = {
	complete(model: Model, context: Context, options: CompleteOptions): Promise<AssistantMessage>;
	stream(model: Model, context: Context, options: CompleteOptions): AssistantMessageStream;
};

/**
 * 单次请求解析出的鉴权载荷。
 * 与官方 pi-ai 的差异：官方还会在这里放自定义请求头（headers）和按凭据覆盖的服务地址（baseUrl），目前只保留 apiKey。
 */
export type ModelAuth = {
	apiKey?: string;
};

/**
 * 鉴权解析结果，把请求凭据与诊断元信息分开。
 * 与官方 pi-ai 的差异：官方还会在这里附带凭据来源标签（source，供界面展示）和服务商级环境覆盖（env）。
 */
export type AuthResult = {
	auth: ModelAuth;
};

/**
 * 基于 API 密钥的 provider 鉴权配置，负责展示名称与延迟解析凭据。
 * 与官方 pi-ai 的差异：官方还会在这里提供无副作用的可用性检查（check），方便选模界面判断服务商是否已配置。
 */
export type ApiKeyAuth = {
	name: string;
	resolve(): Promise<AuthResult | undefined>;
};

/**
 * provider 持有的鉴权方式，用于区分不同的鉴权机制。
 * 与官方 pi-ai 的差异：官方还会在这里并列支持 OAuth 登录与刷新流程（oauth），目前只实现 apiKey 通道。
 */
export type ProviderAuth = {
	apiKey?: ApiKeyAuth;
};
