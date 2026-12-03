import {
	Agent,
	type AgentEventListener,
	type AgentMessage,
	type AgentTool,
	type StreamFn,
} from "nano-pi-agent-core";
import { contentText, type Model } from "nano-pi-ai";
import { createCodingTools } from "../tools/index.ts";
import {
	type CompactionResult,
	prepareCompaction,
	compact as runCompaction,
} from "./compaction.ts";
import { DefaultResourceLoader, type ResourceLoader } from "./resources.ts";
import { SessionManager } from "./session-manager.ts";
import { SettingsManager } from "./settings.ts";

/** 创建 `AgentSession` 的配置选项。 */
export type CreateAgentSessionOptions = {
	cwd: string;
	agentDir: string;
	model: Model;
	streamFn: StreamFn;
	settingsManager?: SettingsManager;
	resourceLoader?: ResourceLoader;
	/** 可选会话持久化管理器；未传时默认使用内存会话 `SessionManager.inMemory(cwd)`。 */
	sessionManager?: SessionManager;
	/** 可选自定义工具列表；未传时默认挂载内置四件套（`read`/`bash`/`edit`/`write`）。 */
	// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组因函数参数逆变需要 any，与 nano-pi-agent-core 一致
	tools?: AgentTool<any>[];
};

/**
 * 面向代码仓库的最小会话封装：
 * 在 `nano-pi-agent-core` 的 `Agent` 之上组合两层配置、`AGENTS.md` 系统提示词与内置编程工具。
 * 后续小节将在此类上增量加入 JSONL 会话持久化、上下文压缩与扩展生命周期。
 */
export class AgentSession {
	public readonly agent: Agent;
	public readonly cwd: string;
	public readonly settingsManager: SettingsManager;
	public readonly resourceLoader: ResourceLoader;
	public readonly sessionManager: SessionManager;
	private readonly unsubscribePersistence: () => void;

	constructor(params: {
		agent: Agent;
		cwd: string;
		settingsManager: SettingsManager;
		resourceLoader: ResourceLoader;
		sessionManager: SessionManager;
	}) {
		this.agent = params.agent;
		this.cwd = params.cwd;
		this.settingsManager = params.settingsManager;
		this.resourceLoader = params.resourceLoader;
		this.sessionManager = params.sessionManager;
		// 监听底层 Agent 产出的每条完整消息（user / assistant / toolResult），自动追加到会话树。
		this.unsubscribePersistence = this.agent.subscribe((event) => {
			if (event.type === "message_end") {
				this.sessionManager.appendMessage(event.message);
			}
		});
	}

	/** 当前活跃上下文中的所有消息。 */
	get messages(): AgentMessage[] {
		return this.agent.state.messages;
	}

	/** 当前生效的系统提示词。 */
	get systemPrompt(): string {
		return this.agent.state.systemPrompt;
	}

	/** 返回当前已挂载工具的名称列表。 */
	getActiveToolNames(): string[] {
		return this.agent.state.tools.map((tool) => tool.name);
	}

	/** 发送一条用户提示词并等待整轮工具循环结束。 */
	async prompt(text: string): Promise<void> {
		await this.agent.prompt(text);
	}

	/** 订阅底层 `Agent` 的流式与工具执行事件，返回取消订阅函数。 */
	subscribe(listener: AgentEventListener): () => void {
		return this.agent.subscribe(listener);
	}

	/** 提取最近一条助手消息的纯文本内容（与官方 `session.getLastAssistantText()` 语义对齐）。 */
	getLastAssistantText(): string | undefined {
		for (let i = this.agent.state.messages.length - 1; i >= 0; i--) {
			const msg = this.agent.state.messages[i];
			if (msg && msg.role === "assistant") {
				return contentText(msg.content);
			}
		}
		return undefined;
	}

	/**
	 * 手动触发上下文压缩：按 `compaction.keepRecentTokens` 切分历史、调用模型生成摘要、
	 * 将 `CompactionEntry` 追加到会话树并即时替换内存中 `Agent` 的活跃消息列表。
	 */
	async compact(customInstructions?: string, signal?: AbortSignal): Promise<CompactionResult> {
		const entries = this.sessionManager.getBranch();
		const settings = this.settingsManager.getCompactionSettings();
		const preparation = prepareCompaction(entries, settings);
		if (!preparation) {
			throw new Error("当前会话没有可压缩的历史消息");
		}
		const result = await runCompaction(
			preparation,
			this.agent.state.model,
			this.agent.streamFn,
			customInstructions,
			signal,
		);
		this.sessionManager.appendCompaction(
			result.summary,
			result.firstKeptEntryId,
			result.tokensBefore,
		);
		const rebuilt = this.sessionManager.buildSessionContext();
		this.agent.state.messages = [...rebuilt.messages];
		return result;
	}

	/** 中止当前正在进行的模型输出或工具调用。 */
	abort(): void {
		this.agent.abort();
	}

	/** 释放会话资源（退订持久化监听并中止活跃运行，供 `try ... finally` 统一调用）。 */
	dispose(): void {
		this.unsubscribePersistence();
		this.agent.abort();
	}
}

/**
 * 组装配置、项目上下文、内置编程工具与底层 `Agent`，返回可直接交互的 `AgentSession`。
 */
export async function createAgentSession(
	options: CreateAgentSessionOptions,
): Promise<{ session: AgentSession }> {
	// 1. 解析 settingsManager、resourceLoader 与 sessionManager；
	const settingsManager =
		options.settingsManager ?? SettingsManager.create(options.cwd, options.agentDir);
	let resourceLoader = options.resourceLoader;
	if (!resourceLoader) {
		resourceLoader = new DefaultResourceLoader({
			cwd: options.cwd,
			agentDir: options.agentDir,
			settingsManager,
		});
		await resourceLoader.reload();
	}
	const sessionManager = options.sessionManager ?? SessionManager.inMemory(options.cwd);

	// 2. 准备工具列表与系统提示词，并从 sessionManager 重建当前分支的历史消息；
	const tools = options.tools ?? createCodingTools(options.cwd);
	const systemPrompt = resourceLoader.buildSystemPrompt(tools);
	const initialMessages = sessionManager.buildSessionContext().messages;

	// 3. 实例化底层 Agent 并包装成 AgentSession 返回。
	const agent = new Agent({
		initialState: {
			model: options.model,
			systemPrompt,
			tools,
			messages: initialMessages,
		},
		streamFn: options.streamFn,
	});

	return {
		session: new AgentSession({
			agent,
			cwd: options.cwd,
			settingsManager,
			resourceLoader,
			sessionManager,
		}),
	};
}
