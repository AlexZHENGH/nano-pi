import type { Api, Model } from "@earendil-works/pi-ai";
import {
	// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
	createAgentSession,
	DefaultResourceLoader,
	type ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
import safetyGuardExtension from "./safety-guard.ts";

/** 工具调用执行记录，用于测试断言与终端日志展示。 */
export type GuardedToolRecord = {
	toolName: string;
	args: unknown;
	isError: boolean;
	outputText: string;
};

/** 终端实时观测事件。 */
export type GuardedSessionEvent =
	| { type: "tool_start"; toolName: string; args: unknown }
	| {
			type: "tool_end";
			toolName: string;
			isError: boolean;
			outputText: string;
	  };

/** 运行受扩展守卫保护的 Coding Agent 会话参数。 */
export type GuardedSessionOptions = {
	cwd: string;
	agentDir: string;
	modelRuntime: ModelRuntime;
	model: Model<Api>;
	prompt: string;
	/** 可选的静态工具裁剪名单（传给 `createAgentSession({ excludeTools })`）。 */
	excludeTools?: string[];
	/** 可选的实时事件观察回调。 */
	onEvent?: (event: GuardedSessionEvent) => void;
};

/** 扩展守卫会话的运行结果。 */
export type GuardedSessionOutcome = {
	/** 会话最终生效的工具名称列表（包含扩展注册的工具，已扣除 `excludeTools`）。 */
	activeToolNames: string[];
	/** 本轮对话中模型实际发起的工具调用记录（含被守卫拦截的调用）。 */
	toolRecords: GuardedToolRecord[];
	/** 助手最终回复文本。 */
	finalReply: string;
};

/** 从工具执行结果对象中提取纯文本内容，便于日志展示与断言。 */
export function extractToolOutputText(result: unknown): string {
	if (!result || typeof result !== "object") {
		return "";
	}
	const content = (result as { content?: unknown }).content;
	if (!Array.isArray(content)) {
		return "";
	}
	return content
		.filter(
			(block): block is { type: "text"; text: string } =>
				Boolean(block) &&
				typeof block === "object" &&
				(block as { type?: unknown }).type === "text" &&
				typeof (block as { text?: unknown }).text === "string",
		)
		.map((block) => block.text)
		.join("\n")
		.trim();
}

/**
 * 挂载 `safetyGuardExtension` 运行一轮 Coding Agent 会话：
 * 1. 通过 `DefaultResourceLoader({ extensionFactories: [safetyGuardExtension] })` 加载扩展；
 * 2. 结合可选的 `excludeTools` 创建会话，订阅工具执行事件并运行 `session.prompt(options.prompt)`；
 * 3. 在 `finally` 中释放资源，返回生效工具列表、工具调用记录与助手最终回复。
 */
export async function runGuardedSession(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	options: GuardedSessionOptions,
): Promise<GuardedSessionOutcome> {
	// 1. 创建 SettingsManager.inMemory() 与 DefaultResourceLoader({
	//      cwd: options.cwd,
	//      agentDir: options.agentDir,
	//      settingsManager,
	//      extensionFactories: [safetyGuardExtension],
	//    }) 并调用 await resourceLoader.reload()。
	// 2. 调用 createAgentSession({
	//      cwd: options.cwd,
	//      agentDir: options.agentDir,
	//      modelRuntime: options.modelRuntime,
	//      model: options.model,
	//      settingsManager,
	//      resourceLoader,
	//      sessionManager: SessionManager.inMemory(),
	//      excludeTools: options.excludeTools,
	//    }) 创建会话。
	// 3. 订阅 session.subscribe(...) 收集 tool_execution_start / tool_execution_end 记录并转发 options.onEvent，
	//    调用 await session.prompt(options.prompt)，在 finally 中 session.dispose()，返回 GuardedSessionOutcome。
	// TODO: 挂载 safetyGuardExtension 扩展、运行会话并收集工具执行记录
	return {
		activeToolNames: [],
		toolRecords: [],
		finalReply: "",
	};
}
