import { createErrorAssistantMessage, type Message, type Model } from "nano-pi-ai";
import { defaultConvertToLlm, runAgentLoop } from "./agent-loop.ts";
import type {
	AgentContext,
	AgentEvent,
	AgentEventListener,
	AgentLoopConfig,
	AgentMessage,
	AgentState,
	AgentTool,
	StreamFn,
} from "./types.ts";

/**
 * 创建 `Agent` 实例所需的配置选项。
 * `initialState.model` 与 `streamFn` 为必填项，其余字段均提供合理默认值。
 * 与官方 pi-agent-core 的差异：官方还支持 `thinkingLevel`、工具钩子、队列模式与 `sessionId` 等选项，
 * 其中工具钩子与队列会在下一课补齐。
 */
export type AgentOptions = {
	initialState: {
		model: Model;
		systemPrompt?: string;
		// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组因函数参数逆变需要 any，与官方 pi-agent-core 一致
		tools?: AgentTool<any>[];
		messages?: AgentMessage[];
	};
	streamFn: StreamFn;
	convertToLlm?: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
	transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
};

/** 单次活跃运行的内部句柄，用于重入守卫、取消信号派发与 `waitForIdle()` 等待。 */
type ActiveRun = {
	promise: Promise<void>;
	resolve: () => void;
	abortController: AbortController;
};

/**
 * 在无状态 `runAgentLoop()` 之上封装的有状态 Agent 外壳：
 * 负责维护多轮会话状态（`state`）、事件订阅者集合（`subscribe()`）、
 * 运行中重入守卫与取消信号（`prompt()` / `abort()` / `waitForIdle()`）以及会话重置（`reset()`）。
 */
export class Agent {
	private _state: AgentState;
	private readonly listeners = new Set<AgentEventListener>();
	private activeRun?: ActiveRun;

	public convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
	public transformContext?: (
		messages: AgentMessage[],
		signal?: AbortSignal,
	) => Promise<AgentMessage[]>;
	public streamFn: StreamFn;

	constructor(options: AgentOptions) {
		this._state = {
			systemPrompt: options.initialState.systemPrompt ?? "",
			model: options.initialState.model,
			tools: options.initialState.tools ? [...options.initialState.tools] : [],
			messages: options.initialState.messages ? [...options.initialState.messages] : [],
			isStreaming: false,
			streamingMessage: undefined,
			pendingToolCalls: new Set<string>(),
			errorMessage: undefined,
		};
		this.convertToLlm = options.convertToLlm ?? defaultConvertToLlm;
		this.transformContext = options.transformContext;
		this.streamFn = options.streamFn;
	}

	/** 读取或按需更新当前 Agent 状态（运行中修改 `model` / `systemPrompt` 会在下一次 `prompt()` 启动时生效）。 */
	get state(): AgentState {
		return this._state;
	}

	/**
	 * 订阅 Agent 生命周期事件，返回用于解除订阅的函数。
	 * @param fn 事件监听器（支持同步或异步函数）。
	 */
	subscribe(fn: AgentEventListener): () => void {
		// 将 fn 加入 this.listeners，并返回一个调用 this.listeners.delete(fn) 的取消订阅函数。
		this.listeners.add(fn);
		return () => {
			this.listeners.delete(fn);
		};
	}

	/**
	 * 发起一次完整的 Agent 运行，返回的 Promise 会在本轮运行彻底结束（`agent_end` 且所有监听器完成、`isStreaming` 恢复为 `false`）后才 resolve。
	 * 若当前已有活跃运行则直接抛出错误，防止并发重入破坏状态。
	 * 与官方 pi-agent-core 的差异：官方还支持传入 `images?: ImageContent[]`；这里仅处理文本与 `AgentMessage`。
	 */
	async prompt(message: AgentMessage | AgentMessage[]): Promise<void>;
	async prompt(input: string): Promise<void>;
	async prompt(input: string | AgentMessage | AgentMessage[]): Promise<void> {
		// 1. 重入守卫：若 this.activeRun 已存在，直接抛出错误提醒等待当前运行结束。
		if (this.activeRun) {
			throw new Error("Agent 正在运行中，请等待当前运行结束或改用队列接口。");
		}

		// 2. 创建本次运行的 AbortController 与 pending Promise，登记到 this.activeRun；
		//    更新 _state：isStreaming = true，streamingMessage = undefined，errorMessage = undefined。
		const abortController = new AbortController();
		let resolvePromise = () => {};
		const promise = new Promise<void>((resolve) => {
			resolvePromise = resolve;
		});
		this.activeRun = { promise, resolve: resolvePromise, abortController };

		this._state.isStreaming = true;
		this._state.streamingMessage = undefined;
		this._state.errorMessage = undefined;

		// 3. 在 try / catch / finally 中执行完整运行：
		//    - try：用 normalizePromptInput(input) 规范化输入，捕获 createContextSnapshot() 与 createLoopConfig()，
		//      调用 await runAgentLoop(messages, contextSnapshot, loopConfig, (event) => this.processEvent(event, signal), signal, this.streamFn)；
		//    - catch：调用 await this.handleRunFailure(error, signal)；
		//    - finally：调用 this.finishRun() 复位 isStreaming / streamingMessage 并 resolve activeRun。
		const { signal } = abortController;
		try {
			const messages = this.normalizePromptInput(input);
			await runAgentLoop(
				messages,
				this.createContextSnapshot(),
				this.createLoopConfig(),
				(event) => this.processEvent(event, signal),
				signal,
				this.streamFn,
			);
		} catch (error) {
			await this.handleRunFailure(error, signal);
		} finally {
			this.finishRun();
		}
	}

	/** 中止当前正在进行的运行（若当前空闲则什么也不做）。 */
	abort(): void {
		// 调用 this.activeRun?.abortController.abort() 触发取消信号。
		this.activeRun?.abortController.abort();
	}

	/** 清空消息历史与最近一次错误信息，将运行状态复位为空闲。 */
	reset(): void {
		// 清空 _state.messages、复位 isStreaming / streamingMessage / pendingToolCalls / errorMessage。
		this._state.messages = [];
		this._state.isStreaming = false;
		this._state.streamingMessage = undefined;
		this._state.pendingToolCalls = new Set<string>();
		this._state.errorMessage = undefined;
	}

	/** 等待当前活跃运行彻底结束；若当前已处于空闲状态则立即 resolve。 */
	async waitForIdle(): Promise<void> {
		// 若 this.activeRun 存在则 await this.activeRun.promise。
		if (this.activeRun) {
			await this.activeRun.promise;
		}
	}

	/** 将字符串、单条消息或消息数组统一规范化为 `AgentMessage[]`。 */
	protected normalizePromptInput(input: string | AgentMessage | AgentMessage[]): AgentMessage[] {
		if (typeof input === "string") {
			return [{ role: "user", content: input, timestamp: Date.now() }];
		}
		return Array.isArray(input) ? [...input] : [input];
	}

	/** 在每次运行启动时捕获一份上下文快照，隔离运行期间外部对 `state` 的修改。 */
	protected createContextSnapshot(): AgentContext {
		return {
			systemPrompt: this._state.systemPrompt,
			messages: [...this._state.messages],
			tools: [...this._state.tools],
		};
	}

	/** 在每次运行启动时捕获一份循环配置快照，确保整轮运行沿用启动时的 `model` 与转换管线。 */
	protected createLoopConfig(): AgentLoopConfig {
		return {
			model: this._state.model,
			convertToLlm: this.convertToLlm,
			transformContext: this.transformContext,
		};
	}

	/**
	 * 归约单条事件到本地状态 `_state`，再按顺序 `await` 通知所有已注册的监听器。
	 * 因为 `runAgentLoop()` 会 `await` 这个方法，所以每条事件触发时状态与监听器都严格同步。
	 */
	protected async processEvent(event: AgentEvent, signal: AbortSignal): Promise<void> {
		// 1. 按 event.type 更新 this._state：
		//    - message_start / message_update：更新 streamingMessage = event.message
		//    - message_end：清空 streamingMessage = undefined，并将 event.message 推入 _state.messages
		//    - turn_end：若 event.message 是 assistant 且带有 errorMessage，写入 _state.errorMessage
		//    - agent_end：清空 streamingMessage = undefined
		switch (event.type) {
			case "message_start":
			case "message_update":
				this._state.streamingMessage = event.message;
				break;
			case "message_end":
				this._state.streamingMessage = undefined;
				this._state.messages.push(event.message);
				break;
			case "tool_execution_start": {
				const next = new Set(this._state.pendingToolCalls);
				next.add(event.toolCallId);
				this._state.pendingToolCalls = next;
				break;
			}
			case "tool_execution_end": {
				const next = new Set(this._state.pendingToolCalls);
				next.delete(event.toolCallId);
				this._state.pendingToolCalls = next;
				break;
			}
			case "turn_end":
				if (event.message.role === "assistant" && event.message.errorMessage) {
					this._state.errorMessage = event.message.errorMessage;
				}
				break;
			case "agent_end":
				this._state.streamingMessage = undefined;
				break;
		}

		// 2. 遍历 this.listeners（建议遍历快照 [...this.listeners]，避免监听器内部取消订阅影响迭代），
		//    依次 await listener(event, signal)。
		for (const listener of [...this.listeners]) {
			await listener(event, signal);
		}
	}

	/** 将未预期异常收敛成标准错误助手消息并补齐剩余生命周期事件，避免状态停留在半途。 */
	protected async handleRunFailure(error: unknown, signal: AbortSignal): Promise<void> {
		const failureMessage = createErrorAssistantMessage(
			this._state.model,
			error,
			signal.aborted ? "aborted" : "error",
		);
		await this.processEvent({ type: "message_start", message: failureMessage }, signal);
		await this.processEvent({ type: "message_end", message: failureMessage }, signal);
		await this.processEvent({ type: "turn_end", message: failureMessage, toolResults: [] }, signal);
		await this.processEvent({ type: "agent_end", messages: [failureMessage] }, signal);
	}

	/** 结束当前活跃运行：复位流式标记并唤醒所有等待 `waitForIdle()` 的调用方。 */
	protected finishRun(): void {
		this._state.isStreaming = false;
		this._state.streamingMessage = undefined;
		this._state.pendingToolCalls = new Set<string>();
		this.activeRun?.resolve();
		this.activeRun = undefined;
	}
}
