import type {
	Api,
	AssistantMessage,
	Message,
	Model,
	Tool,
} from "@earendil-works/pi-ai";
import {
	type AgentSession,
	type CompactionResult,
	createAgentSession,
	DefaultResourceLoader,
	type ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

/** 实际发送给底层模型的单次请求快照，用于从 LLM 视角观测上下文与系统提示词变化。 */
export type LlmRequestSnapshot = {
	/** 本次实验中的请求序号（从 1 开始递增）。 */
	index: number;
	/** 当前请求所属阶段标签（例如“第 1 轮对话（压缩前）”“session.compact() 摘要请求”）。 */
	stage: string;
	/** 本次请求对应的模型标识（`provider/modelId`）。 */
	model: string;
	/** 发送给模型的完整系统提示词（未传时为空字符串）。 */
	systemPrompt: string;
	/** 本次请求生效的完整工具定义列表（摘要请求通常为空数组）。 */
	tools: Tool[];
	/** 本次请求按顺序发送给模型的全部消息。 */
	messages: Array<{ role: string; text: string }>;
};

/** 底层模型针对单次请求返回的完整助手响应快照。 */
export type LlmResponseSnapshot = {
	/** 对应的请求序号（与 `LlmRequestSnapshot.index` 一一对应）。 */
	index: number;
	/** 对应的阶段标签。 */
	stage: string;
	/** 模型停止原因（例如 `"stop"`、`"toolUse"`、`"length"`、`"error"`）。 */
	stopReason: AssistantMessage["stopReason"];
	/** 本次响应的 token 用量统计。 */
	usage: AssistantMessage["usage"];
	/** 若调用出错，记录错误信息。 */
	errorMessage?: string;
	/** 模型按原始顺序返回的全部内容块（`thinking`、`text`、`toolCall` 等）。 */
	content: AssistantMessage["content"];
};

/** 执行“多轮对话 → 手动压缩 → 压缩后追问”实验的输入参数。 */
export type CompactSessionOptions = {
	cwd: string;
	agentDir: string;
	sessionDir: string;
	modelRuntime: ModelRuntime;
	model: Model<Api>;
	/** 压缩前依次发送的多轮初始提示词（建议至少 3 轮，以便切出早期历史）。 */
	initialPrompts: string[];
	/** 传给 `session.compact(customInstructions)` 的自定义摘要侧重点。 */
	customInstructions?: string;
	/** 压缩完成后发送的验证追问。 */
	followUpPrompt: string;
	/** 保留近期上下文的 token 预算（默认设小为 `1`，便于短对话稳定切出切点）。 */
	keepRecentTokens?: number;
	/** 可选的底层 LLM 请求观察回调，用于记录每次真实发给模型的上下文快照。 */
	onLlmRequest?: (snapshot: LlmRequestSnapshot) => void;
	/** 可选的底层 LLM 响应观察回调，用于记录每次模型返回的完整内容块与用量。 */
	onLlmResponse?: (snapshot: LlmResponseSnapshot) => void;
};

/** 上下文压缩实验的结构化结果。 */
export type CompactSessionOutcome = {
	/** 落盘的 JSONL 会话文件路径（包含全部原始轮次 + 追加的 `compaction` 条目）。 */
	sessionFile: string;
	/** 触发 `compact()` 前 `session.messages` 的消息条数。 */
	messagesBeforeCompact: number;
	/** 完成 `compact()` 后、追问前 `session.messages` 的消息条数。 */
	messagesAfterCompact: number;
	/** `session.compact()` 返回的摘要与切点元数据。 */
	compaction: CompactionResult;
	/** 压缩后追问得到的助手最终回复。 */
	followUpReply: string;
};

/** 将单条 LLM 消息的内容块格式化为便于终端阅读的完整文本。 */
function formatMessageContent(message: Message): string {
	if (typeof message.content === "string") {
		return message.content;
	}
	const parts: string[] = [];
	for (const block of message.content) {
		if (block.type === "text") {
			parts.push(block.text);
		} else if (block.type === "toolCall") {
			parts.push(
				`[toolCall: ${block.name}(${JSON.stringify(block.arguments)})]`,
			);
		} else if (block.type === "thinking") {
			parts.push(`[thinking]\n${block.thinking}`);
		} else if (block.type === "image") {
			parts.push(`[image: ${block.mimeType}]`);
		}
	}
	return parts.join("\n");
}

/**
 * 包装 `session.agent.streamFunction`，在不改变任何模型行为的前提下，
 * 拦截正常 `prompt()` 与 `session.compact()` 发出的每一次底层 LLM 请求与响应。
 */
export function attachLlmRequestObserver(
	session: AgentSession,
	getStage: () => string,
	onLlmRequest?: (snapshot: LlmRequestSnapshot) => void,
	onLlmResponse?: (snapshot: LlmResponseSnapshot) => void,
): void {
	if (!onLlmRequest && !onLlmResponse) {
		return;
	}

	const originalStreamFn = session.agent.streamFunction;
	let requestIndex = 0;

	session.agent.streamFunction = (model, context, streamOptions) => {
		requestIndex += 1;
		const index = requestIndex;
		const stage = getStage();

		if (onLlmRequest) {
			// TranscriptContext 把系统提示词、命名段落与工具声明统一折进 role === "system" 的消息中。
			const systemParts: string[] = [];
			const activeTools = new Map<string, Tool>();
			const conversationMessages: Array<{ role: string; text: string }> = [];

			for (const message of context.messages) {
				if (message.role === "system") {
					const baseText = formatMessageContent(message).trim();
					if (baseText) {
						systemParts.push(baseText);
					}
					if (message.sections) {
						for (const section of Object.values(message.sections)) {
							if (section) {
								systemParts.push(section);
							}
						}
					}
					for (const tool of message.toolsAdded ?? []) {
						activeTools.set(tool.name, tool);
					}
					for (const tool of message.toolsRemoved ?? []) {
						activeTools.delete(tool.name);
					}
					continue;
				}
				conversationMessages.push({
					role: message.role,
					text: formatMessageContent(message),
				});
			}

			onLlmRequest({
				index,
				stage,
				model: `${model.provider}/${model.id}`,
				systemPrompt: systemParts.join("\n\n"),
				tools: [...activeTools.values()],
				messages: conversationMessages,
			});
		}

		const streamOrPromise = originalStreamFn(model, context, streamOptions);
		if (onLlmResponse) {
			// 在不干扰主事件流的前提下，订阅流结束后的完整 AssistantMessage。
			void Promise.resolve(streamOrPromise)
				.then((stream) => stream.result())
				.then((assistantMessage) => {
					onLlmResponse({
						index,
						stage,
						stopReason: assistantMessage.stopReason,
						usage: assistantMessage.usage,
						errorMessage: assistantMessage.errorMessage,
						content: assistantMessage.content,
					});
				})
				.catch(() => {
					// 观测失败不影响主流程。
				});
		}

		return streamOrPromise;
	};
}

/**
 * 运行一次完整的上下文压缩实验：
 * 1. 用较小的 `keepRecentTokens` 创建持久化 `AgentSession`，顺序跑完 `initialPrompts`；
 * 2. 调用 `session.compact(customInstructions)` 把早期轮次压缩为一条 `compaction` 条目追加进 JSONL；
 * 3. 在瘦身后的上下文上继续执行 `followUpPrompt` 并返回对比数据。
 */
export async function runCompactionWorkflow(
	options: CompactSessionOptions,
): Promise<CompactSessionOutcome> {
	// 1. 构建 SettingsManager.inMemory({ compaction: { enabled: true, keepRecentTokens: options.keepRecentTokens ?? 1, reserveTokens: 1 } })、
	//    DefaultResourceLoader（记得 await resourceLoader.reload()）与 SessionManager.create(options.cwd, options.sessionDir)，
	//    再调用 createAgentSession(...) 创建会话；若传入了观察回调，调用 attachLlmRequestObserver(...) 挂载观测器。
	//    顺序执行每一条 options.initialPrompts（await session.prompt(p)），记录 messagesBeforeCompact = session.messages.length，
	//    然后调用 const compaction = await session.compact(options.customInstructions)，记录 messagesAfterCompact = session.messages.length。
	const settingsManager = SettingsManager.inMemory({
		compaction: {
			enabled: true,
			keepRecentTokens: options.keepRecentTokens ?? 1,
			reserveTokens: 1,
		},
	});
	const resourceLoader = new DefaultResourceLoader({
		cwd: options.cwd,
		agentDir: options.agentDir,
		settingsManager,
	});
	await resourceLoader.reload();

	const sessionManager = SessionManager.create(options.cwd, options.sessionDir);
	const { session } = await createAgentSession({
		cwd: options.cwd,
		agentDir: options.agentDir,
		modelRuntime: options.modelRuntime,
		model: options.model,
		settingsManager,
		resourceLoader,
		sessionManager,
	});

	let currentStage = "初始化";
	attachLlmRequestObserver(
		session,
		() => currentStage,
		options.onLlmRequest,
		options.onLlmResponse,
	);

	try {
		for (const [index, prompt] of options.initialPrompts.entries()) {
			currentStage = `第 ${index + 1} 轮对话（压缩前）`;
			await session.prompt(prompt);
		}
		const messagesBeforeCompact = session.messages.length;
		currentStage = "session.compact() 摘要请求";
		const compaction = await session.compact(options.customInstructions);
		const messagesAfterCompact = session.messages.length;

		// 2. 订阅 session.subscribe()（或调用 session.getLastAssistantText()）获取压缩后追问的助手回复：
		//    调用 await session.prompt(options.followUpPrompt)，
		//    在 finally 中 session.dispose() 释放资源，返回 CompactSessionOutcome。
		currentStage = `第 ${options.initialPrompts.length + 1} 轮追问（压缩后）`;
		await session.prompt(options.followUpPrompt);
		const followUpReply = (session.getLastAssistantText() ?? "").trim();
		const sessionFile = sessionManager.getSessionFile();
		if (!sessionFile) {
			throw new Error("持久化会话未生成有效的 sessionFile");
		}

		return {
			sessionFile,
			messagesBeforeCompact,
			messagesAfterCompact,
			compaction,
			followUpReply,
		};
	} finally {
		session.dispose();
	}
}
