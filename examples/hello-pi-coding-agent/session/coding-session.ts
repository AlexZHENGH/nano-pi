import type { Api, Model } from "@earendil-works/pi-ai";
import { contentText } from "@earendil-works/pi-ai";
import {
	type AgentToolResult,
	createAgentSession,
	DefaultResourceLoader,
	type ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

/** 运行一次 `createAgentSession()` 本地编程任务所需的输入参数。 */
export type CodingTaskOptions = {
	/** 项目工作目录（包含 `.pi/settings.json`、`AGENTS.md` 与源代码）。 */
	cwd: string;
	/** 全局配置目录（对应日常的 `~/.pi/agent/`）。 */
	agentDir: string;
	/** 已注册好模型提供方的 `ModelRuntime`。 */
	modelRuntime: ModelRuntime;
	/** 本次会话使用的模型定义。 */
	model: Model<Api>;
	/** 发给 Coding Agent 的编程任务指令。 */
	prompt: string;
	/** 可选：工具开始执行时回调，用于 CLI 实时观测工具名与入参。 */
	onToolStart?: (toolName: string, args: unknown) => void;
	/** 可选：工具执行结束时回调，用于 CLI 实时观测工具输出文本与是否报错。 */
	onToolEnd?: (toolName: string, isError: boolean, output: string) => void;
	/** 可选：助手流式文本增量回调，用于 CLI 实时打印回复。 */
	onTextDelta?: (delta: string) => void;
};

/** 编程任务执行完毕后的结构化摘要，便于 CLI 打印与测试断言。 */
export type CodingTaskResult = {
	/** 经由“全局 → 项目”两层合并后生效的思考等级。 */
	thinkingLevel: string;
	/** `DefaultResourceLoader` 组装好的最终系统提示词（含项目 `AGENTS.md`）。 */
	systemPrompt: string;
	/** 会话默认启用的内置工具名称列表。 */
	toolNames: string[];
	/** 本次任务实际触发执行的工具名序列（按执行顺序）。 */
	toolCalls: string[];
	/** 助手最后一条文本回复。 */
	finalText: string;
};

/**
 * 用官方 `@earendil-works/pi-coding-agent` SDK 启动一个隔离的编程会话，
 * 加载全局 + 项目两层配置与 `AGENTS.md`，并在 `cwd` 中执行给定的编程任务。
 */
export async function runCodingTask(
	options: CodingTaskOptions,
): Promise<CodingTaskResult> {
	// 1. 构建两层配置与资源加载器，再创建 AgentSession：
	//    - const settingsManager = SettingsManager.create(options.cwd, options.agentDir);
	//    - const resourceLoader = new DefaultResourceLoader({ cwd: options.cwd, agentDir: options.agentDir, settingsManager });
	//      并调用 await resourceLoader.reload() 发现项目 AGENTS.md 与配置；
	//    - 调用 await createAgentSession({
	//        cwd: options.cwd,
	//        agentDir: options.agentDir,
	//        modelRuntime: options.modelRuntime,
	//        model: options.model,
	//        settingsManager,
	//        resourceLoader,
	//        sessionManager: SessionManager.inMemory(options.cwd),
	//      }) 得到 { session }。
	const settingsManager = SettingsManager.create(options.cwd, options.agentDir);
	const resourceLoader = new DefaultResourceLoader({
		cwd: options.cwd,
		agentDir: options.agentDir,
		settingsManager,
	});
	await resourceLoader.reload();

	const { session } = await createAgentSession({
		cwd: options.cwd,
		agentDir: options.agentDir,
		modelRuntime: options.modelRuntime,
		model: options.model,
		settingsManager,
		resourceLoader,
		sessionManager: SessionManager.inMemory(options.cwd),
	});

	// 2. 订阅 session.subscribe((event) => ...) 并运行任务：
	//    - 收到 tool_execution_start 时把 event.toolName 记入 toolCalls，并调用 options.onToolStart?.(event.toolName, event.args)；
	//    - 收到 tool_execution_end 时从 event.result 提取纯文本并调用 options.onToolEnd?.(event.toolName, event.isError, output)；
	//    - 收到 message_update 且 event.assistantMessageEvent.type === "text_delta" 时调用 options.onTextDelta?.(delta)；
	//    - 收到 message_end 且 event.message.role === "assistant" 时，
	//      用 contentText(event.message.content).trim() 更新非空 finalText；
	//    - 调用 await session.prompt(options.prompt)；
	//    - 在 finally 中调用 unsubscribe() 与 session.dispose() 释放资源，
	//      返回 { thinkingLevel: session.thinkingLevel, systemPrompt: session.systemPrompt,
	//      toolNames: session.getActiveToolNames(), toolCalls, finalText }。
	const toolCalls: string[] = [];
	let finalText = "";
	const unsubscribe = session.subscribe((event) => {
		if (event.type === "tool_execution_start") {
			toolCalls.push(event.toolName);
			options.onToolStart?.(event.toolName, event.args);
		} else if (event.type === "tool_execution_end") {
			const typed = event.result as AgentToolResult<unknown> | undefined;
			const output = contentText(typed?.content ?? []);
			options.onToolEnd?.(event.toolName, event.isError, output);
		} else if (
			event.type === "message_update" &&
			event.assistantMessageEvent.type === "text_delta"
		) {
			options.onTextDelta?.(event.assistantMessageEvent.delta);
		} else if (
			event.type === "message_end" &&
			event.message.role === "assistant"
		) {
			const text = contentText(event.message.content).trim();
			if (text) finalText = text;
		}
	});

	try {
		await session.prompt(options.prompt);
		return {
			thinkingLevel: session.thinkingLevel,
			systemPrompt: session.systemPrompt,
			toolNames: session.getActiveToolNames(),
			toolCalls,
			finalText,
		};
	} finally {
		unsubscribe();
		session.dispose();
	}
}
