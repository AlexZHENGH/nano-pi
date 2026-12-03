import {
	Agent,
	type AgentEventListener,
	type AgentMessage,
	type AgentTool,
	type StreamFn,
} from "nano-pi-agent-core";
import { contentText, type Model } from "nano-pi-ai";
import { createCodingTools } from "../tools/index.ts";
import { DefaultResourceLoader, type ResourceLoader } from "./resources.ts";
import { SettingsManager } from "./settings.ts";

/** 创建 `AgentSession` 的配置选项。 */
export type CreateAgentSessionOptions = {
	cwd: string;
	agentDir: string;
	model: Model;
	streamFn: StreamFn;
	settingsManager?: SettingsManager;
	resourceLoader?: ResourceLoader;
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

	constructor(params: {
		agent: Agent;
		cwd: string;
		settingsManager: SettingsManager;
		resourceLoader: ResourceLoader;
	}) {
		this.agent = params.agent;
		this.cwd = params.cwd;
		this.settingsManager = params.settingsManager;
		this.resourceLoader = params.resourceLoader;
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

	/** 中止当前正在进行的模型输出或工具调用。 */
	abort(): void {
		this.agent.abort();
	}

	/** 释放会话资源（当前中止活跃运行，供 `try ... finally` 统一调用）。 */
	dispose(): void {
		this.agent.abort();
	}
}

/**
 * 组装配置、项目上下文、内置编程工具与底层 `Agent`，返回可直接交互的 `AgentSession`。
 */
export async function createAgentSession(
	options: CreateAgentSessionOptions,
): Promise<{ session: AgentSession }> {
	// 1. 解析 settingsManager（默认 SettingsManager.create(options.cwd, options.agentDir)）与
	//    resourceLoader（若未传入则新建 DefaultResourceLoader 并 await resourceLoader.reload()）；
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

	// 2. 准备工具列表 tools = options.tools ?? createCodingTools(options.cwd)，
	//    调用 resourceLoader.buildSystemPrompt(tools) 构建系统提示词；
	const tools = options.tools ?? createCodingTools(options.cwd);
	const systemPrompt = resourceLoader.buildSystemPrompt(tools);

	// 3. 实例化 new Agent({ initialState: { model: options.model, systemPrompt, tools }, streamFn: options.streamFn })，
	//    包装成 new AgentSession({ agent, cwd: options.cwd, settingsManager, resourceLoader }) 返回。
	const agent = new Agent({
		initialState: {
			model: options.model,
			systemPrompt,
			tools,
		},
		streamFn: options.streamFn,
	});

	return {
		session: new AgentSession({
			agent,
			cwd: options.cwd,
			settingsManager,
			resourceLoader,
		}),
	};
}
