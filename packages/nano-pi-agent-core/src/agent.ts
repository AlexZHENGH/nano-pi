import { createErrorAssistantMessage, type Message, type Model } from "nano-pi-ai";
import { defaultConvertToLlm, runAgentLoop, runAgentLoopContinue } from "./agent-loop.ts";
import type {
	AfterToolCallContext,
	AfterToolCallResult,
	AgentContext,
	AgentEvent,
	AgentEventListener,
	AgentLoopConfig,
	AgentMessage,
	AgentState,
	AgentTool,
	BeforeToolCallContext,
	BeforeToolCallResult,
	QueueMode,
	StreamFn,
} from "./types.ts";

/**
 * 创建 `Agent` 实例所需的配置选项。
 * `initialState.model` 与 `streamFn` 为必填项，其余字段均提供合理默认值。
 * 与官方 pi-agent-core 的差异：官方还支持 `thinkingLevel`、`sessionId`、`transport` 与 `toolExecution` 等选项。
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
	beforeToolCall?: (
		context: BeforeToolCallContext,
		signal?: AbortSignal,
	) => Promise<BeforeToolCallResult | undefined>;
	afterToolCall?: (
		context: AfterToolCallContext,
		signal?: AbortSignal,
	) => Promise<AfterToolCallResult | undefined>;
	steeringMode?: QueueMode;
	followUpMode?: QueueMode;
};

/** 单次活跃运行的内部句柄，用于重入守卫、取消信号派发与 `waitForIdle()` 等待。 */
type ActiveRun = {
	promise: Promise<void>;
	resolve: () => void;
	abortController: AbortController;
};

/**
 * 待发送消息队列：支持 `"one-at-a-time"`（每次取队首 1 条）与 `"all"`（一次性全部取出）两种出队模式。
 */
class PendingMessageQueue {
	private messages: AgentMessage[] = [];
	public mode: QueueMode;

	constructor(mode: QueueMode) {
		this.mode = mode;
	}

	enqueue(message: AgentMessage): void {
		this.messages.push(message);
	}

	hasItems(): boolean {
		return this.messages.length > 0;
	}

	drain(): AgentMessage[] {
		if (this.messages.length === 0) return [];
		if (this.mode === "all") {
			const all = this.messages;
			this.messages = [];
			return all;
		}
		const first = this.messages.shift();
		return first ? [first] : [];
	}

	clear(): void {
		this.messages = [];
	}
}

/**
 * 在无状态 `runAgentLoop()` 之上封装的有状态 Agent 外壳：
 * 负责维护多轮会话状态（`state`）、事件订阅者集合（`subscribe()`）、
 * 工具前后钩子、`steering` / `followUp` 双消息队列、运行中重入守卫与取消信号，以及 `continue()` 续跑。
 */
export class Agent {
	private _state: AgentState;
	private readonly listeners = new Set<AgentEventListener>();
	private readonly steeringQueue: PendingMessageQueue;
	private readonly followUpQueue: PendingMessageQueue;
	private activeRun?: ActiveRun;

	public convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
	public transformContext?: (
		messages: AgentMessage[],
		signal?: AbortSignal,
	) => Promise<AgentMessage[]>;
	public beforeToolCall?: (
		context: BeforeToolCallContext,
		signal?: AbortSignal,
	) => Promise<BeforeToolCallResult | undefined>;
	public afterToolCall?: (
		context: AfterToolCallContext,
		signal?: AbortSignal,
	) => Promise<AfterToolCallResult | undefined>;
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
		this.beforeToolCall = options.beforeToolCall;
		this.afterToolCall = options.afterToolCall;
		this.steeringQueue = new PendingMessageQueue(options.steeringMode ?? "one-at-a-time");
		this.followUpQueue = new PendingMessageQueue(options.followUpMode ?? "one-at-a-time");
		this.streamFn = options.streamFn;
	}

	/** 读取或按需更新当前 Agent 状态（运行中修改 `model` / `systemPrompt` / `tools` 会在下一次 `prompt()` 启动时生效）。 */
	get state(): AgentState {
		return this._state;
	}

	/** 读取或修改 `steering` 队列出队模式（默认 `"one-at-a-time"`）。 */
	get steeringMode(): QueueMode {
		return this.steeringQueue.mode;
	}

	set steeringMode(mode: QueueMode) {
		this.steeringQueue.mode = mode;
	}

	/** 读取或修改 `followUp` 队列出队模式（默认 `"one-at-a-time"`）。 */
	get followUpMode(): QueueMode {
		return this.followUpQueue.mode;
	}

	set followUpMode(mode: QueueMode) {
		this.followUpQueue.mode = mode;
	}

	/**
	 * 订阅 Agent 生命周期事件，返回用于解除订阅的函数。
	 * @param fn 事件监听器（支持同步或异步函数）。
	 */
	subscribe(fn: AgentEventListener): () => void {
		this.listeners.add(fn);
		return () => {
			this.listeners.delete(fn);
		};
	}

	/**
	 * 同步排入一条转向消息：当前 Turn 的工具全部执行完毕后立即注入，优先级高于 `followUp`。
	 */
	steer(message: AgentMessage): void {
		this.steeringQueue.enqueue(message);
	}

	/**
	 * 同步排入一条追问消息：仅在本轮不再有工具调用且 `steering` 为空、即将结束运行时取出执行。
	 */
	followUp(message: AgentMessage): void {
		this.followUpQueue.enqueue(message);
	}

	/** 清空 `steering` 队列中的待处理消息。 */
	clearSteeringQueue(): void {
		this.steeringQueue.clear();
	}

	/** 清空 `followUp` 队列中的待处理消息。 */
	clearFollowUpQueue(): void {
		this.followUpQueue.clear();
	}

	/** 清空全部待处理队列消息。 */
	clearAllQueues(): void {
		this.steeringQueue.clear();
		this.followUpQueue.clear();
	}

	/** 判断 `steering` 或 `followUp` 队列中是否仍有未消费的消息。 */
	hasQueuedMessages(): boolean {
		return this.steeringQueue.hasItems() || this.followUpQueue.hasItems();
	}

	/**
	 * 发起一次完整的 Agent 运行，返回的 Promise 会在本轮运行彻底结束（`agent_end` 且所有监听器完成、`isStreaming` 恢复为 `false`）后才 resolve。
	 * 若当前已有活跃运行则直接抛出错误，提醒改用 `steer()` 或 `followUp()`。
	 */
	async prompt(message: AgentMessage | AgentMessage[]): Promise<void>;
	async prompt(input: string): Promise<void>;
	async prompt(input: string | AgentMessage | AgentMessage[]): Promise<void> {
		if (this.activeRun) {
			throw new Error("Agent 正在运行中，请等待当前运行结束或改用 steer() / followUp() 队列接口。");
		}
		const messages = this.normalizePromptInput(input);
		await this.runPromptMessages(messages);
	}

	/**
	 * 在空闲状态下不追加新参数直接续跑：
	 * - 队尾为 `user` / `toolResult` 时直接原样续发（常用于失败重试或恢复会话）；
	 * - 队尾为 `assistant` 时优先取出 `steeringQueue`，其次取出 `followUpQueue` 启动新一轮；若两队列均空则抛错。
	 */
	async continue(): Promise<void> {
		// 1. 重入守卫：若 this.activeRun 存在则抛错；
		if (this.activeRun) {
			throw new Error("Agent 正在运行中，请等待当前运行结束后再调用 continue()。");
		}

		// 2. 检查 this._state.messages 是否为空，为空则抛错；
		const lastMessage = this._state.messages[this._state.messages.length - 1];
		if (!lastMessage) {
			throw new Error("No messages to continue from");
		}

		// 3. 查看队尾消息 lastMessage：
		//    - 若 lastMessage.role === "assistant"：
		//      * 先尝试 this.steeringQueue.drain()，非空则调用 await this.runPromptMessages(queuedSteering, { skipInitialSteeringPoll: true }) 并返回；
		//      * 再尝试 this.followUpQueue.drain()，非空则调用 await this.runPromptMessages(queuedFollowUps) 并返回；
		//      * 若两队列皆空，抛出 Error("Cannot continue from message role: assistant")。
		//    - 否则调用 await this.runContinuation() 原样续跑。
		if (lastMessage.role === "assistant") {
			const queuedSteering = this.steeringQueue.drain();
			if (queuedSteering.length > 0) {
				await this.runPromptMessages(queuedSteering, { skipInitialSteeringPoll: true });
				return;
			}

			const queuedFollowUps = this.followUpQueue.drain();
			if (queuedFollowUps.length > 0) {
				await this.runPromptMessages(queuedFollowUps);
				return;
			}

			throw new Error("Cannot continue from message role: assistant");
		}

		await this.runContinuation();
	}

	/** 中止当前正在进行的运行（若当前空闲则什么也不做）。 */
	abort(): void {
		this.activeRun?.abortController.abort();
	}

	/** 清空消息历史、待处理队列与最近一次错误信息，将运行状态复位为空闲。 */
	reset(): void {
		this._state.messages = [];
		this._state.isStreaming = false;
		this._state.streamingMessage = undefined;
		this._state.pendingToolCalls = new Set<string>();
		this._state.errorMessage = undefined;
		this.clearAllQueues();
	}

	/** 等待当前活跃运行彻底结束；若当前已处于空闲状态则立即 resolve。 */
	async waitForIdle(): Promise<void> {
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

	/** 在每次运行启动时捕获一份循环配置快照，确保整轮运行沿用启动时的模型、钩子与队列轮询逻辑。 */
	protected createLoopConfig(options: { skipInitialSteeringPoll?: boolean } = {}): AgentLoopConfig {
		let skipInitialSteeringPoll = options.skipInitialSteeringPoll === true;
		return {
			model: this._state.model,
			convertToLlm: this.convertToLlm,
			transformContext: this.transformContext,
			beforeToolCall: this.beforeToolCall,
			afterToolCall: this.afterToolCall,
			getSteeringMessages: async () => {
				if (skipInitialSteeringPoll) {
					skipInitialSteeringPoll = false;
					return [];
				}
				return this.steeringQueue.drain();
			},
			getFollowUpMessages: async () => this.followUpQueue.drain(),
		};
	}

	/** 用一组起始消息驱动完整的生命周期运行。 */
	protected async runPromptMessages(
		messages: AgentMessage[],
		options: { skipInitialSteeringPoll?: boolean } = {},
	): Promise<void> {
		await this.runWithLifecycle(async (signal) => {
			await runAgentLoop(
				messages,
				this.createContextSnapshot(),
				this.createLoopConfig(options),
				(event) => this.processEvent(event, signal),
				signal,
				this.streamFn,
			);
		});
	}

	/** 从当前上下文直接续跑完整的生命周期运行。 */
	protected async runContinuation(): Promise<void> {
		await this.runWithLifecycle(async (signal) => {
			await runAgentLoopContinue(
				this.createContextSnapshot(),
				this.createLoopConfig(),
				(event) => this.processEvent(event, signal),
				signal,
				this.streamFn,
			);
		});
	}

	/** 统一管理单次运行的句柄、流式标记、异常兜底与 `finally` 收尾。 */
	protected async runWithLifecycle(
		executor: (signal: AbortSignal) => Promise<void>,
	): Promise<void> {
		if (this.activeRun) {
			throw new Error("Agent 正在运行中。");
		}

		const abortController = new AbortController();
		let resolvePromise = () => {};
		const promise = new Promise<void>((resolve) => {
			resolvePromise = resolve;
		});
		this.activeRun = { promise, resolve: resolvePromise, abortController };

		this._state.isStreaming = true;
		this._state.streamingMessage = undefined;
		this._state.errorMessage = undefined;

		const { signal } = abortController;
		try {
			await executor(signal);
		} catch (error) {
			await this.handleRunFailure(error, signal);
		} finally {
			this.finishRun();
		}
	}

	/**
	 * 归约单条事件到本地状态 `_state`，再按顺序 `await` 通知所有已注册的监听器。
	 * 因为 `runAgentLoop()` 会 `await` 这个方法，所以每条事件触发时状态与监听器都严格同步。
	 */
	protected async processEvent(event: AgentEvent, signal: AbortSignal): Promise<void> {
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
