import type {
	AssistantMessage,
	AssistantMessageEvent,
	AssistantMessageStream,
	Context,
	Message,
	Model,
	ModelsCompleteOptions,
	TextContent,
	Tool,
	ToolResultMessage,
} from "nano-pi-ai";
import type { Schema, Static } from "nano-pi-schema";

/**
 * 供上层应用通过 TypeScript 声明合并（Declaration Merging）扩展的自定义消息注册表。
 * 为什么这里用 `interface` 而不是 `type`：
 * `type` 别名不允许重复声明，而 `interface` 允许外部代码在不修改库源码的前提下追加成员，
 * 从而把自定义界面消息（如提示横幅、压缩摘要）纳入 `AgentMessage` 联合类型。
 *
 * @example
 * ```ts
 * declare module "nano-pi-agent-core" {
 *   interface CustomAgentMessages {
 *     artifact: ArtifactMessage;
 *     notification: NotificationMessage;
 *   }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: 留空供调用方通过声明合并扩展自定义消息类型
export interface CustomAgentMessages {}

/**
 * Agent 会话历史中的消息类型：在标准模型消息 `Message` 之外，并入应用通过声明合并注册的自定义消息。
 * 类型拆解：`CustomAgentMessages[keyof CustomAgentMessages]` 是索引访问类型——
 * - 当没有任何扩展声明时，`keyof CustomAgentMessages` 为 `never`，索引访问结果也是 `never`，
 *   `Message | never` 自动化简为 `Message`；
 * - 当上层声明了 `interface CustomAgentMessages { notice: { role: "notice"; text: string } }` 时，
 *   `keyof` 变成 `"notice"`，整个类型自动展开为 `Message | { role: "notice"; text: string }`。
 */
export type AgentMessage = Message | CustomAgentMessages[keyof CustomAgentMessages];

/**
 * 传给模型层的流式请求函数契约。
 * `Agent` 和 `agentLoop` 不直接耦合某一个具体的 `Models` 实例或网络传输，
 * 只要满足这个签名（同步或异步返回 `AssistantMessageStream`），就可以自由注入 `models.streamSimple.bind(models)` 或离线测试桩。
 * 与官方 pi-agent-core 的差异：官方的 `StreamFn` 额外接收 `thinkingLevel`、`sessionId` 等选项；
 * 这里直接复用 `nano-pi-ai` 的 `ModelsCompleteOptions`（含 `apiKey`、`fetch`、`signal`）。
 */
export type StreamFn = (
	model: Model,
	context: Context,
	options?: ModelsCompleteOptions,
) => AssistantMessageStream | Promise<AssistantMessageStream>;

/**
 * 单次工具执行的返回值（也可作为 `onUpdate` 的中间进度返回值）。
 * - `content`：发给模型阅读的文本内容块数组；
 * - `details`：给界面、日志或审计逻辑读取的结构化详情，不会发送给模型；
 * - `isError`：可选错误标记，允许工具在不抛异常的前提下主动回报失败并保留 `details`。
 * 与官方 pi-agent-core 的差异：官方还支持 `ImageContent`、`structuredContent`、`usage` 与 `terminate`。
 */
export type AgentToolResult<TDetails = unknown> = {
	content: TextContent[];
	details: TDetails;
	isError?: boolean;
};

/**
 * 工具在 `execute()` 运行期间向外部推送中间进度的回调函数类型。
 * 回调作用域绑定到当次 `execute()` 调用，调用结束后再次触发会被忽略。
 */
export type AgentToolUpdateCallback<TDetails = unknown> = (
	partialResult: AgentToolResult<TDetails>,
) => void;

/**
 * 判断类型参数 `T` 是否为 `any` 的条件类型技巧：
 * 只有当 `T` 是 `any` 时，`1 & T` 仍为 `any`，`0 extends any` 为 `true`；
 * 对其他任意类型（包括 `unknown`、`never` 或具体 `Schema`），`0 extends 1 & T` 均为 `false`。
 */
type IsAny<T> = 0 extends 1 & T ? true : false;

/**
 * 推导工具 `execute()` 的参数类型：
 * - 传入具体 schema（如 `typeof StockArgs`）时展开为 `Static<TParameters>`（如 `{ sku: string }`）；
 * - 传入 `any`（即用于异构工具数组的 `AgentTool<any>`）时保持 `any`，避免 `Static<any>` 退化为 `unknown` 导致逆变赋值失败。
 */
export type AgentToolParams<TParameters> = IsAny<TParameters> extends true
	? // biome-ignore lint/suspicious/noExplicitAny: 配合 AgentTool<any> 容纳异构工具数组，与官方 pi-agent-core 一致
		any
	: Static<TParameters>;

/**
 * `nano-pi-agent-core` 的可执行工具定义：在 `nano-pi-ai` 的 `Tool` 声明之上，
 * 补齐展示名称 `label` 以及带静态参数类型推导的 `execute()` 实现。
 */
export type AgentTool<TParameters extends Schema = Schema, TDetails = unknown> = Tool & {
	label: string;
	parameters: TParameters;
	execute: (
		toolCallId: string,
		params: AgentToolParams<TParameters>,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<TDetails>,
	) => Promise<AgentToolResult<TDetails>>;
};

/**
 * 传入无状态 `agentLoop()` 的会话上下文快照。
 * 与 `nano-pi-ai` 的 `Context` 的区别在于：`messages` 使用可扩展的 `AgentMessage[]`，
 * `tools` 使用可执行工具 `AgentTool[]`，循环会自动把它们转成标准 `Context` 发给底层模型。
 */
export type AgentContext = {
	systemPrompt: string;
	messages: AgentMessage[];
	// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组因函数参数逆变需要 any，与官方 pi-agent-core 一致
	tools?: AgentTool<any>[];
};

/**
 * 无状态循环的运行配置，描述本次运行使用的模型以及消息转换管线。
 * 与官方 pi-agent-core 的差异：官方还包含工具钩子、队列轮询、思考级别、动态密钥解析等字段，
 * 它们会在后续课程按职责逐步补充。
 */
export type AgentLoopConfig = {
	/** 本次循环调用的模型定义。 */
	model: Model;
	/**
	 * 每次发起模型请求前调用，把 `AgentMessage[]` 过滤或映射成 `nano-pi-ai` 认识的标准 `Message[]`。
	 * 允许同步返回或异步返回 `Promise<Message[]>`。
	 */
	convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
	/**
	 * 可选的上下文预处理钩子，在 `convertToLlm` 之前运行。
	 * 常用于裁剪过长历史或临时注入背景信息，不会修改外部传入的原始消息数组。
	 */
	transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
};

/**
 * `agentLoop()` 向外推送的生命周期事件辨别联合（以 `type` 字段区分事件种类）。
 * 带工具调用时，一个 Turn 在助手消息结束后会依次产出 `tool_execution_start`、`tool_execution_update`（可选）、
 * `tool_execution_end` 以及对应 `toolResult` 消息的 `message_start`/`message_end`，随后以 `turn_end` 结算并进入下一轮。
 * 与官方 pi-agent-core 的差异：官方把 `tool_execution_end.result` 与 `partialResult` 标为 `any`，
 * 这里直接收紧为 `AgentToolResult<unknown>`，消费方无需手动补标类型。
 */
export type AgentEvent =
	| { type: "agent_start" }
	| { type: "agent_end"; messages: AgentMessage[] }
	| { type: "turn_start" }
	| { type: "turn_end"; message: AgentMessage; toolResults: ToolResultMessage[] }
	| { type: "message_start"; message: AgentMessage }
	| {
			type: "message_update";
			message: AssistantMessage;
			assistantMessageEvent: AssistantMessageEvent;
	  }
	| { type: "message_end"; message: AgentMessage }
	| { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown }
	| {
			type: "tool_execution_update";
			toolCallId: string;
			toolName: string;
			args: unknown;
			partialResult: AgentToolResult<unknown>;
	  }
	| {
			type: "tool_execution_end";
			toolCallId: string;
			toolName: string;
			result: AgentToolResult<unknown>;
			isError: boolean;
	  };

/**
 * `Agent.subscribe()` 接收的事件监听器签名。
 * 允许同步或异步函数，并透传当前运行的 `AbortSignal`；
 * `Agent` 在推进循环时会依次 `await` 每个监听器，保证状态更新与异步副作用严格有序。
 */
export type AgentEventListener = (event: AgentEvent, signal: AbortSignal) => Promise<void> | void;

/**
 * 有状态 `Agent` 对外暴露的运行时状态快照。
 * 与官方 pi-agent-core 的差异：官方还包含 `thinkingLevel`。
 */
export type AgentState = {
	/** 当前系统提示词；运行中修改会在下一次 `prompt()` 启动时生效。 */
	systemPrompt: string;
	/** 当前使用的模型；运行中修改会在下一次 `prompt()` 启动时生效。 */
	model: Model;
	/** 当前可供模型调用的可执行工具列表；运行中修改会在下一次 `prompt()` 启动时生效。 */
	// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组因函数参数逆变需要 any，与官方 pi-agent-core 一致
	tools: AgentTool<any>[];
	/** 跨多轮对话持续累积的完整消息历史。 */
	messages: AgentMessage[];
	/** 标记 Agent 当前是否处于活跃运行状态。 */
	isStreaming: boolean;
	/** 流式生成中的当前消息快照，空闲时为 `undefined`。 */
	streamingMessage: AgentMessage | undefined;
	/** 当前正在执行中的工具调用 ID 集合。 */
	pendingToolCalls: Set<string>;
	/** 最近一次运行遇到的错误信息，正常运行时为 `undefined`。 */
	errorMessage: string | undefined;
};
