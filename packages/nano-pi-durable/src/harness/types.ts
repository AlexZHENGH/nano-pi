import type { Tool } from "nano-pi-ai";
import type { Schema, Static } from "nano-pi-schema";
import type { Session } from "../session/session.ts";
import type { ConversationId, TaskDefinition, TaskId } from "../types.ts";

/**
 * 判断类型参数 `T` 是否为 `any` 的条件类型技巧：
 * 当 `T` 为 `any` 时，`T extends never ? true : false` 分发为 `boolean`，`boolean extends boolean` 为 `true`；
 * 对任意具体 `Schema` 或 `unknown`，结果为 `false`。
 */
type IsAny<T> = boolean extends (T extends never ? true : false) ? true : false;

/**
 * 根据工具的参数 Schema `TParameters` 自动推导 `execute(args)` 的静态参数类型：
 * - 传入具体 Schema（如 `typeof readSchema`）时，展开为 `nano-pi-schema` 的 `Static<TParameters>`（如 `{ path: string }`）；
 * - 传入 `any`（即用于异构工具数组的 `AnyToolRegistration`）时保持 `any`，避免函数参数逆变导致异构工具无法装入同一数组。
 */
export type ToolArgs<TParameters> = IsAny<TParameters> extends true
	? // biome-ignore lint/suspicious/noExplicitAny: 配合 AnyToolRegistration 容纳异构工具数组
		any
	: Static<TParameters>;

/**
 * 单次工具执行的返回值结构。
 *
 * 与官方差异：省略了 `structuredOutput`、`diagnostics`、`usage` 与 `control` 通道，
 * 保留最核心的 `output`（发给模型）、`details`（给界面或测试读取）与 `isError`。
 */
export type ToolExecutionResult<TDetails = unknown> = {
	readonly output: string;
	readonly details?: TDetails;
	readonly isError?: boolean;
};

/**
 * 嵌套工具调用（通过 `api.executeTool()` 派生子 `ToolTask`）的返回结果。
 *
 * 与官方差异：省略了 `structuredOutput`、`details`、`diagnostics`、`usage` 与 `durationMs`，
 * 保留核心的 `taskId`（调度器中真实的持久化子任务 ID）、`output` 与必填的 `isError`。
 */
export type NestedToolExecutionResult = {
	readonly taskId: TaskId;
	readonly output: string;
	readonly isError: boolean;
};

/**
 * 工具在 `execute()` 运行期间收到的上下文句柄。
 *
 * 与官方差异：省略了 `env` 与 `park/resume` 检查点；
 * 保留 `conversationId`、`callId`、`session`、`registry` 快照、`signal`，
 * 以及通过 `Scheduler` 派生嵌套子 `ToolTask` 的 `executeTool()`。
 */
export type ToolExecutionApi<TDetails = unknown> = {
	readonly conversationId: ConversationId;
	readonly callId: string;
	readonly session: Session;
	readonly registry: RegistrySnapshot;
	readonly signal: AbortSignal;
	/**
	 * 通过 `Scheduler` 派生一个归属于当前父任务的嵌套 `ToolTask` 并等待其终结。
	 *
	 * 子调用会经过与顶层调用完全一致的 Schema 校验与 `beforeTool` 守卫链，
	 * 且受父任务的 `ownership: { kind: "task", taskId }` 约束（父任务中止时自动级联取消），
	 * 但不会向对话提交线写入顶层 `ToolResultEntry`。
	 */
	executeTool(
		name: string,
		args: Record<string, unknown>,
		options?: { readonly signal?: AbortSignal },
	): Promise<NestedToolExecutionResult>;
	/** 仅用于编译期承载详情类型 `TDetails` 的幽灵标记，运行时恒为 `undefined`。 */
	readonly __details?: TDetails;
};

/**
 * 扩展注册到 `Registry` 的可执行工具定义。
 *
 * 通过 `defineTool()` 创建时，`TParameters` 自动从 `parameters` 推导，
 * 进而把 `execute(args, api, signal)` 的第一个参数 `args` 精确收窄为 `Static<TParameters>`。
 */
export type ToolRegistration<TParameters extends Schema = Schema, TDetails = unknown> = {
	readonly name: string;
	readonly description: string;
	readonly parameters: TParameters;
	execute(
		args: ToolArgs<TParameters>,
		api: ToolExecutionApi<TDetails>,
		signal: AbortSignal,
	): Promise<ToolExecutionResult<TDetails> | string> | ToolExecutionResult<TDetails> | string;
};

/** 擦除参数与详情泛型后的工具定义，用于 `Extension.tools` 与 `Registry` 容纳异构工具数组。 */
// biome-ignore lint/suspicious/noExplicitAny: 容纳不同 Schema 的异构工具数组
export type AnyToolRegistration = ToolRegistration<any, any>;

/** 渲染系统提示段落时传入的上下文。 */
export type PromptInput = {
	readonly conversationId: ConversationId;
};

/**
 * 系统提示词的动态段落定义。
 *
 * 默认 `tag` 为 `true`，渲染时以 `<key>\n...\n</key>` 包裹；设为 `false` 时直接拼接原文。
 */
export type PromptSection = {
	readonly key: string;
	render(input: PromptInput): string | undefined;
	readonly tag?: boolean;
};

/** 擦除泛型后的任务定义，用于 `Registry` 与 `hook()` 接受任意持久化任务。 */
// biome-ignore lint/suspicious/noExplicitAny: 容纳不同输入/状态/输出/钩子类型的任务定义
export type AnyTask = TaskDefinition<any, any, any, any>;

/**
 * 从任务定义 `K` 中提取其声明的钩子映射类型。
 *
 * 类型拆解：`K extends TaskDefinition<infer _I, infer _S, infer _O, infer H> ? H : never`
 * 例如 `HooksOf<typeof ToolTask>` 展开为 `ToolHooks`（即 `{ readonly beforeTool: BeforeToolHook }`）。
 */
export type HooksOf<K> = K extends TaskDefinition<infer _I, infer _S, infer _O, infer H>
	? H
	: never;

/** 通过 `hook(Task, handlers)` 构造的任务钩子注册项。 */
export type HookRegistration = {
	readonly task: string;
	readonly handlers: object;
};

/**
 * 声明式 `Harness` 扩展对象。
 *
 * 与官方差异：省略了 `namespace`（Code Mode 命名空间元数据）与 `wraps`（`wrapTool`/`wrapSection` 包装器），
 * 保留 `name`、`tools`、`sections`、`hooks` 与 `tasks` 五个核心装配槽位。
 */
export type Extension<Tool extends AnyToolRegistration = AnyToolRegistration> = {
	readonly name: string;
	readonly tools?: readonly Tool[];
	readonly sections?: readonly PromptSection[];
	readonly hooks?: readonly HookRegistration[];
	readonly tasks?: readonly AnyTask[];
};

/**
 * 不可变的注册表发布快照（纯只读视图接口）。
 *
 * 本类型只在编译期约束只读签名（`readonly` 返回值、无写方法）；
 * 运行时由 `RegistryState` 的 ES `#` 私有字段封装与 `RegistryImpl` 的写时复制发布共同保证：
 * 每次 `install()` / `uninstall()` 都会原子发布全新快照实例，避免执行中的回合读到半更新状态。
 */
export type RegistrySnapshot<Tool extends AnyToolRegistration = AnyToolRegistration> = {
	installed(): readonly Extension<Tool>[];
	extension(name: string): Extension<Tool> | undefined;
	tools(): readonly { readonly extension: Extension<Tool>; readonly tool: Tool }[];
	tool(name: string): Tool | undefined;
	sections(): readonly { readonly extension: Extension<Tool>; readonly section: PromptSection }[];
	hooksFor<K extends AnyTask>(task: K): readonly Partial<HooksOf<K>>[];
	aiTools(): Tool_Ai[];
	tasks(): readonly AnyTask[];
	task(kind: string): AnyTask | undefined;
};

/** `nano-pi-ai` 的纯 Schema 工具声明别名，避免与泛型参数 `Tool` 重名。 */
type Tool_Ai = Tool;

/**
 * 应用拥有的扩展注册表。
 *
 * 通过 `createRegistry()` 创建，支持 `install()` / `uninstall()`、`snapshot()` 与 `subscribe()`。
 */
export type Registry<Tool extends AnyToolRegistration = AnyToolRegistration> = {
	snapshot(): RegistrySnapshot<Tool>;
	subscribe(listener: () => void): () => void;
	install(extension: Extension<Tool>): void;
	uninstall(extension: Extension): void;
};

/** 传给 `ToolTask` 的 `beforeTool` 守卫钩子的工具调用信息。 */
export type ToolCallInvocation = {
	readonly toolCallId: string;
	readonly toolName: string;
	readonly arguments: Record<string, unknown>;
	readonly conversationId: ConversationId;
};

/** `beforeTool` 守卫钩子的放行或拦截决策。 */
export type BeforeToolDecision =
	| { readonly allow: true }
	| { readonly allow: false; readonly reason: string };

/** 工具执行前的守卫钩子函数。 */
export type BeforeToolHook = (
	call: ToolCallInvocation,
) => Promise<BeforeToolDecision> | BeforeToolDecision;

/** `ToolTask` 对外暴露的钩子映射（通过 `hook(ToolTask, { beforeTool })` 挂载）。 */
export type ToolHooks = {
	readonly beforeTool: BeforeToolHook;
};

/** `GenerationTask` 对外暴露的钩子映射。 */
export type GenerationHooks = {
	readonly beforeGenerate?: (conversationId: ConversationId) => Promise<void> | void;
};

/** 提交对话输入时面对并发忙碌状态的处理策略。 */
export type WhenBusyPolicy = "reject" | "steer" | "queue";

/** 提交准入决策的辨别联合。 */
export type SubmissionAdmissionDecision =
	| { readonly kind: "reuse"; readonly submissionId: string }
	| { readonly kind: "start" }
	| { readonly kind: "steer"; readonly targetSubmissionId: string }
	| { readonly kind: "queue" };
