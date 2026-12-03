import { isAbsolute, resolve } from "node:path";
// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后将用到 pathToFileURL，完成后删除这一行
import { pathToFileURL } from "node:url";
import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "nano-pi-agent-core";
import type { Schema, Static } from "nano-pi-schema";

/** 扩展向宿主 UI 发出的通知级别。 */
export type ExtensionNotificationType = "info" | "warning" | "error";

/**
 * 扩展可用的宿主 UI 能力接口（单向状态栏与通知）。
 * - 纯 SDK / `print` 模式下 `ctx.hasUI === false`，`ctx.ui` 为安全空实现；
 * - `rpc` 模式下 `ctx.hasUI === true`，转为 `extension_ui_request` NDJSON 帧推送给宿主进程；
 * - `interactive` 模式下 `ctx.hasUI === true`，直接更新终端状态栏与通知区。
 *
 * 与官方 `pi-coding-agent` 的差异：省略了交互式弹窗（`select` / `confirm` / `input`）、
 * 自定义 widget 与主题切换接口。
 */
export type ExtensionUIContext = {
	setStatus(key: string, text: string | undefined): void;
	notify(message: string, type?: ExtensionNotificationType): void;
};

/** 传递给扩展事件处理器与扩展工具的运行时上下文。 */
export type ExtensionContext = {
	cwd: string;
	hasUI: boolean;
	ui: ExtensionUIContext;
};

/** 会话启动事件载荷（由 `session.bindExtensions()` 触发）。 */
export type SessionStartEvent = {
	type: "session_start";
};

/** 内置工具的强类型参数映射，供 `isToolCallEventType()` 做类型收窄。 */
export type BuiltinToolInputMap = {
	bash: { command: string; timeout?: number };
	read: { path: string; offset?: number; limit?: number };
	write: { path: string; content: string };
	edit: { path: string; oldText: string; newText: string };
};

/** 工具调用前触发的事件载荷。 */
export type ToolCallEvent<TName extends string = string, TInput = Record<string, unknown>> = {
	type: "tool_call";
	toolName: TName;
	toolCallId: string;
	input: TInput;
};

/** `tool_call` 事件处理器的返回值：返回 `{ block: true, reason }` 即拦截本次工具执行。 */
export type ToolCallEventResult = {
	block?: boolean;
	reason?: string;
};

/**
 * 扩展事件名称到 `(event, ctx) => result` 处理器签名的映射。
 * 与官方 `pi-coding-agent` 的差异：聚焦最核心的 `tool_call` 与 `session_start` 两个生命周期事件。
 */
export type ExtensionEventHandlerMap = {
	tool_call: (
		event: ToolCallEvent,
		ctx: ExtensionContext,
	) => ToolCallEventResult | undefined | Promise<ToolCallEventResult | undefined>;
	session_start: (event: SessionStartEvent, ctx: ExtensionContext) => void | Promise<void>;
};

/**
 * 通过 `pi.registerTool(defineTool(...))` 注册的自定义工具定义。
 * 与 `AgentTool` 的差异在于 `execute` 末尾多出第 5 个参数 `ctx: ExtensionContext`，
 * 以便工具在执行时访问 `ctx.cwd` 与 `ctx.ui`。
 */
export type ToolDefinition<TParameters extends Schema = Schema, TDetails = unknown> = {
	name: string;
	label: string;
	description: string;
	promptSnippet?: string;
	parameters: TParameters;
	execute(
		toolCallId: string,
		params: Static<TParameters>,
		signal: AbortSignal | undefined,
		onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
		ctx: ExtensionContext,
	): Promise<AgentToolResult<TDetails>>;
};

/** 扩展工厂注册时拿到的 `pi` 编程接口。 */
export type ExtensionAPI = {
	on<K extends keyof ExtensionEventHandlerMap>(
		event: K,
		handler: ExtensionEventHandlerMap[K],
	): void;
	// biome-ignore lint/suspicious/noExplicitAny: 异构工具参数逆变需要 any，与 AgentTool 一致
	registerTool(definition: ToolDefinition<any, any>): void;
};

/** 单个扩展的入口工厂函数（支持同步或异步注册）。 */
export type ExtensionFactory = (pi: ExtensionAPI) => void | Promise<void>;

/** 已加载的单个扩展实例及其注册的处理器与工具清单。 */
export type LoadedExtension = {
	path: string;
	handlers: {
		tool_call: Array<ExtensionEventHandlerMap["tool_call"]>;
		session_start: Array<ExtensionEventHandlerMap["session_start"]>;
	};
	// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组需要 any
	tools: Array<ToolDefinition<any, any>>;
};

/**
 * 身份辅助函数：在定义扩展工具时提供完整的 `params` 静态类型推导，与官方 `defineTool()` 用法一致。
 */
export function defineTool<TParameters extends Schema, TDetails = unknown>(
	definition: ToolDefinition<TParameters, TDetails>,
): ToolDefinition<TParameters, TDetails> {
	return definition;
}

/**
 * 类型守卫：将 `tool_call` 事件按内置工具名收窄为对应的强类型 `event.input`。
 */
export function isToolCallEventType<K extends keyof BuiltinToolInputMap>(
	toolName: K,
	event: ToolCallEvent,
): event is ToolCallEvent<K, BuiltinToolInputMap[K]> {
	return event.toolName === toolName;
}

/** 创建无头模式下的安全空 UI 上下文（所有调用静默忽略）。 */
export function createNoopUIContext(): ExtensionUIContext {
	return {
		setStatus() {},
		notify() {},
	};
}

/** 把文件路径解析为绝对路径（用于加载 `--extension` 指定的脚本）。 */
export function resolveExtensionPath(cwd: string, extensionPath: string): string {
	return isAbsolute(extensionPath) ? resolve(extensionPath) : resolve(cwd, extensionPath);
}

/**
 * 加载全部扩展工厂与磁盘扩展脚本，运行每个工厂的注册回调并收集事件处理器与自定义工具。
 */
export async function loadExtensions(options: {
	cwd: string;
	extensionFactories?: ExtensionFactory[];
	additionalExtensionPaths?: string[];
}): Promise<LoadedExtension[]> {
	const factories = options.extensionFactories ?? [];
	const paths = options.additionalExtensionPaths ?? [];
	// 没有配置任何扩展时直接短路返回，确保零扩展会话完全无开销。
	if (factories.length === 0 && paths.length === 0) {
		return [];
	}

	// 1. 准备待执行的 { path, factory } 列表：
	//    - 对 extensionFactories，以 `<inline:${index}>` 作为 path 加入列表；
	//    - 对 additionalExtensionPaths，用 resolveExtensionPath(options.cwd, p) 转绝对路径后
	//      通过 await import(pathToFileURL(absPath).href) 动态加载，取 mod.default 作为 factory（非函数时抛错）；
	// 2. 逐个构造空的 handlers（{ tool_call: [], session_start: [] }）与 tools 数组，
	//    向 factory(api) 注入 { on(event, handler), registerTool(def) } 并 await 执行；
	// 3. 返回收集完成的 LoadedExtension[]。
	// TODO: 加载内存工厂与磁盘扩展脚本，收集全部 handlers 与 tools
	void resolveExtensionPath;
	throw new Error("TODO: 尚未实现 loadExtensions()");
}

/**
 * 扩展运行时调度器：管理 `ExtensionContext`（含 `hasUI` / `ui`），
 * 负责将扩展注册的 `ToolDefinition` 适配为 `AgentTool`，并按顺序分发 `session_start` 与 `tool_call` 事件。
 */
export class ExtensionRunner {
	private readonly extensions: LoadedExtension[];
	private readonly cwd: string;
	private hasUI = false;
	private uiContext: ExtensionUIContext = createNoopUIContext();

	constructor(extensions: LoadedExtension[], cwd: string) {
		this.extensions = extensions;
		this.cwd = cwd;
	}

	/** 返回当前已加载的扩展列表。 */
	getExtensions(): LoadedExtension[] {
		return [...this.extensions];
	}

	/** 绑定宿主 UI 上下文（传入有效 `uiContext` 时置 `hasUI = true`，省略时保持无头模式）。 */
	bindUI(uiContext?: ExtensionUIContext): void {
		if (uiContext) {
			this.hasUI = true;
			this.uiContext = uiContext;
		} else {
			this.hasUI = false;
			this.uiContext = createNoopUIContext();
		}
	}

	/** 构造当前时刻传递给扩展的 `ExtensionContext`。 */
	createContext(): ExtensionContext {
		return {
			cwd: this.cwd,
			hasUI: this.hasUI,
			ui: this.uiContext,
		};
	}

	/** 将所有扩展通过 `pi.registerTool()` 注册的自定义工具适配为 `AgentTool` 列表。 */
	// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组需要 any
	getRegisteredTools(): AgentTool<any>[] {
		// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组需要 any
		const adapted: AgentTool<any>[] = [];
		for (const ext of this.extensions) {
			for (const def of ext.tools) {
				adapted.push({
					name: def.name,
					label: def.label,
					description: def.description,
					parameters: def.parameters,
					execute: (toolCallId, params, signal, onUpdate) =>
						def.execute(toolCallId, params, signal, onUpdate, this.createContext()),
				});
			}
		}
		return adapted;
	}

	/**
	 * 按扩展加载顺序依次触发全部 `session_start` 处理器。
	 */
	async emitSessionStart(): Promise<void> {
		// 1. 若没有任何扩展注册了 session_start，直接返回；
		// 2. 构造 ctx = this.createContext() 与 event = { type: "session_start" as const }，
		//    按顺序 await 每个扩展的 session_start 处理器。
		// TODO: 按顺序分发 session_start 生命周期事件
		throw new Error("TODO: 尚未实现 ExtensionRunner.emitSessionStart()");
	}

	/**
	 * 按扩展加载顺序依次触发全部 `tool_call` 处理器；
	 * 一旦某个处理器返回 `{ block: true, reason }`，立即短路返回该拦截结果。
	 */
	async emitToolCall(
		// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
		event: ToolCallEvent,
	): Promise<ToolCallEventResult | undefined> {
		// 1. 构造 ctx = this.createContext()；
		// 2. 遍历所有扩展的 handlers.tool_call，依次 await handler(event, ctx)；
		// 3. 若某个处理器返回了 result?.block === true，立即返回 { block: true, reason: result.reason }；
		// 4. 全部放行时返回 undefined。
		// TODO: 按顺序分发 tool_call 事件并在命中 block 时短路拦截
		throw new Error("TODO: 尚未实现 ExtensionRunner.emitToolCall()");
	}
}
