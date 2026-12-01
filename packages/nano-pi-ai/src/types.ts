import type { JsonSchema } from "nano-pi-schema";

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
 * 为什么不直接存成 string：模型回复除了文字，还可能混排工具调用（`ToolCall`）或思考过程（`ThinkingContent`），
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
 * 助手回复中的单个工具调用内容块。
 * 当模型决定调用工具时，会在 `AssistantMessage.content` 中放入一个或多个 `ToolCall`。
 * 与官方 pi-ai 的差异：官方把 `arguments` 声明为递归的 `JsonObject`，并附带 `thoughtSignature` 等模型特有签名；
 * 这里用 `Record<string, unknown>` 表示 JSON 解析后的参数对象，由 `validateToolCall()` 在运行时按 schema 校验。
 */
export type ToolCall = {
	/** 内容块类型标签，固定为 `"toolCall"`，用于与 `TextContent` 组成辨别联合。 */
	type: "toolCall";
	/** 本次工具调用的唯一标识，回传 `ToolResultMessage` 时必须填入 `toolCallId` 与之对应。 */
	id: string;
	/** 要调用的工具名称，对应 `Context.tools` 中某一项的 `name`。 */
	name: string;
	/** 模型生成的参数对象（已由协议适配器从 JSON 字符串解析为普通对象）。 */
	arguments: Record<string, unknown>;
};

/**
 * 声明一个可供模型调用的工具。
 * 模型依靠 `description` 决定何时调用它，依靠 `parameters`（一份 JSON Schema）决定传哪些参数。
 * 与官方 pi-ai 的差异：官方用泛型 `Tool<TParameters extends object = object>` 兼容任意 JSON Schema 对象，
 * 并附带 `strict`、`cacheControl` 等可选扩展字段；这里直接约束为 `nano-pi-schema` 的 `JsonSchema`。
 */
export type Tool = {
	/** 工具名称，同一上下文中应唯一，协议层按名称与 `ToolCall.name` 匹配。 */
	name: string;
	/** 给模型阅读的用途说明，越具体越有助于模型判断何时调用。 */
	description: string;
	/** 工具参数的 JSON Schema，既发给模型约束输出，也交给 `validateToolCall()` 做运行时校验。 */
	parameters: JsonSchema;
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
 * - `"error"`：请求或流式读取过程中发生错误；
 * - `"aborted"`：调用方通过 `AbortSignal` 主动取消本次请求。
 * 与官方 pi-ai 的差异：官方还包含 `"deferred"`（异步批处理）。
 */
export type StopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

/**
 * 模型返回的完整助手消息，附带产生它的模型与协议元信息。
 * `content` 可以同时包含文本块（`TextContent`）和工具调用块（`ToolCall`）。
 * 与官方 pi-ai 的差异：官方还记录 token 用量（usage）、服务端响应 ID（responseId）、原始停止原因（rawStopReason）
 * 与耗时（durationMs）；这里保留核心元信息与 `errorMessage`。
 */
export type AssistantMessage = {
	role: "assistant";
	content: (TextContent | ThinkingContent | ToolCall)[];
	api: Api;
	provider: string;
	model: string;
	stopReason: StopReason;
	errorMessage?: string;
	timestamp: number;
};

/**
 * 应用执行完工具后回传给模型的工具结果消息。
 * 必须跟在发出对应 `ToolCall` 的 `AssistantMessage` 之后，并用 `toolCallId` 指向该调用的 `id`。
 * `details` 为可选的结构化附加详情（默认 `unknown`），仅给应用层界面、日志或审计使用，不会发送给模型。
 * 与官方 pi-ai 的差异：官方还支持 `ImageContent` 图片块与 `durationMs`；这里保留核心文本结果块、`details` 与 `isError` 标记。
 */
export type ToolResultMessage<TDetails = unknown> = {
	/** 消息角色，固定为 `"toolResult"`，用于在 `Message` 联合中区分用户消息与助手消息。 */
	role: "toolResult";
	/** 对应的 `ToolCall.id`，协议层靠它把结果与上一次助手消息里的工具调用配对。 */
	toolCallId: string;
	/** 对应的工具名称，便于日志记录以及需要名称的协议使用。 */
	toolName: string;
	/** 返回给模型的工具输出内容块数组，通常包含序列化后的 JSON 或纯文本。 */
	content: TextContent[];
	/** 给界面或审计逻辑读取的结构化附加信息，不会序列化发给模型。 */
	details?: TDetails;
	/** 标记工具执行是否失败，供模型决定重试、换参数还是向用户报错。 */
	isError: boolean;
	/** 记录工具结果产生时的 Unix 毫秒时间戳。 */
	timestamp: number;
};

/**
 * 对话上下文中的消息辨别联合（Discriminated Union）。
 * 通过共同的字面量字段 `role` 区分成员：判断 `message.role` 为 `"user"`、`"assistant"` 或 `"toolResult"` 后，
 * TypeScript 会自动收窄到对应的消息类型。
 * 与官方 pi-ai 的差异：官方还包含 `SystemMessage`；这里沿用 `Context.systemPrompt` 单独传递系统提示词。
 */
export type Message = UserMessage | AssistantMessage | ToolResultMessage;

/**
 * 调用模型时传入的上下文，包含可选的系统提示词、对话历史和可供模型调用的工具列表。
 * 与官方 pi-ai 的差异：官方在进入 provider 前还会规范化为内部 `TranscriptContext`。
 */
export type Context = {
	systemPrompt?: string;
	messages: Message[];
	tools?: Tool[];
};

/**
 * 可注入的 HTTP 请求函数类型，直接复用运行时全局 `fetch` 的签名。
 * 允许调用方在测试中传入本地假实现，而不必修改全局 `globalThis.fetch`。
 */
export type FetchFunction = typeof globalThis.fetch;

/**
 * 单次模型调用的选项。
 * `apiKey` 为可选，因为本机 Ollama 等免密钥服务不需要它；需要密钥的适配器会自行校验。
 * `signal` 用于透传 `AbortSignal`，支持上层 Agent 在运行中途取消底层 HTTP 请求。
 * 与官方 pi-ai 的差异：官方的 `ProviderRequestOptions` / `StreamOptions` 还包含超时、重试、
 * 自定义请求头（headers）和采样参数（temperature / maxTokens）等。
 */
export type CompleteOptions = {
	apiKey?: string;
	fetch?: FetchFunction;
	signal?: AbortSignal;
};

/**
 * 流式回复过程中按顺序发出的事件辨别联合（以 `type` 字段区分事件种类）。
 * 类型拆解：`Exclude<StopReason, "error" | "aborted">` 表示从 `StopReason` 联合中剔除失败与取消分支，
 * 展开结果为 `"stop" | "length" | "toolUse"`——保证 `done` 事件只表示正常结束，错误与取消一律走 `error` 事件。
 * 包含思考（`thinking_*`）、文本（`text_*`）与工具调用（`toolcall_*`）三类完整生命周期事件。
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
	| { type: "toolcall_start"; contentIndex: number; partial: AssistantMessage }
	| {
			type: "toolcall_delta";
			contentIndex: number;
			delta: string;
			partial: AssistantMessage;
	  }
	| {
			type: "toolcall_end";
			contentIndex: number;
			toolCall: ToolCall;
			partial: AssistantMessage;
	  }
	| {
			type: "done";
			reason: Exclude<StopReason, "error" | "aborted">;
			message: AssistantMessage;
	  }
	| { type: "error"; reason: "error" | "aborted"; error: AssistantMessage };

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
 * 对话协议适配器接口，负责把库内统一的 `Context` 转成具体服务的流式 HTTP 请求，并把增量分片还原为标准事件流。
 * 与官方 pi-ai 对齐：底层协议层只维护一套 `stream()` 实现，非流式 `complete()` 由上层 `Models` 统一封装在 `stream().result()` 之上，
 * 避免每个协议适配器重复维护两套几乎相同的请求与解析逻辑。
 * 与官方 pi-ai 的差异：官方将这一层命名为 `ProviderStreams`，并额外提供带简化推理参数的 `streamSimple()`。
 */
export type ChatApi = {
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
