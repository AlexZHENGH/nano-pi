import type {
	AssistantMessage,
	AssistantMessageEvent,
	AssistantMessageStream,
	Context,
	Message,
	Model,
	ModelsCompleteOptions,
	ToolResultMessage,
} from "nano-pi-ai";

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
 * 传入无状态 `agentLoop()` 的会话上下文快照。
 * 与 `nano-pi-ai` 的 `Context` 的区别在于：`messages` 使用可扩展的 `AgentMessage[]`，
 * 需要先经过可选的 `transformContext()` 和必需的 `convertToLlm()` 才能发给底层模型。
 * 与官方 pi-agent-core 的差异：工具列表 `tools` 将在后续课程实现 `AgentTool` 时接入。
 */
export type AgentContext = {
	systemPrompt: string;
	messages: AgentMessage[];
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
 * 一次单轮对话的事件顺序为：
 * `agent_start` → `turn_start` → 用户 `message_start`/`message_end` →
 * 助手 `message_start` → 若干 `message_update` → 助手 `message_end` → `turn_end` → `agent_end`。
 * 与官方 pi-agent-core 的差异：工具执行事件 `tool_execution_*` 将在后续实现 `AgentTool` 时补入。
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
	| { type: "message_end"; message: AgentMessage };

/**
 * `Agent.subscribe()` 接收的事件监听器签名。
 * 允许同步或异步函数，并透传当前运行的 `AbortSignal`；
 * `Agent` 在推进循环时会依次 `await` 每个监听器，保证状态更新与异步副作用严格有序。
 */
export type AgentEventListener = (event: AgentEvent, signal: AbortSignal) => Promise<void> | void;

/**
 * 有状态 `Agent` 对外暴露的运行时状态快照。
 * 与官方 pi-agent-core 的差异：官方还包含 `thinkingLevel`、`tools` 与 `pendingToolCalls`，
 * 其中 `tools` 与 `pendingToolCalls` 将在下一课实现 `AgentTool` 时接入。
 */
export type AgentState = {
	/** 当前系统提示词；运行中修改会在下一次 `prompt()` 启动时生效。 */
	systemPrompt: string;
	/** 当前使用的模型；运行中修改会在下一次 `prompt()` 启动时生效。 */
	model: Model;
	/** 跨多轮对话持续累积的完整消息历史。 */
	messages: AgentMessage[];
	/** 标记 Agent 当前是否处于活跃运行状态。 */
	isStreaming: boolean;
	/** 流式生成中的当前消息快照，空闲时为 `undefined`。 */
	streamingMessage: AgentMessage | undefined;
	/** 最近一次运行遇到的错误信息，正常运行时为 `undefined`。 */
	errorMessage: string | undefined;
};
