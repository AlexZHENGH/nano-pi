import type {
	Agent,
	AgentEvent,
	AgentMessage,
} from "@earendil-works/pi-agent-core";

/**
 * 挂在 `Agent` 上的长期事件观察器。
 * 在整段会话开始时订阅一次，由调用方在会话结束时调用 `unsubscribe()` 统一清理，
 * 与单次 `agent.prompt()` 解耦。
 */
export type AgentObserver = {
	/** 订阅期间收到的所有事件类型，按触发先后顺序排列。 */
	eventTypes: AgentEvent["type"][];
	/** 每条助手消息结束时收集到的完整文本列表。 */
	replies: string[];
	/** 解除对 `Agent` 的事件订阅。 */
	unsubscribe: () => void;
};

/** 连续多轮对话结束后的完整结果。 */
export type ConversationResult = {
	/** 整段会话期间收到的所有事件类型。 */
	eventTypes: AgentEvent["type"][];
	/** 每条助手消息的完整文本列表。 */
	replies: string[];
	/** 对话结束时 `agent.state.messages` 的快照。 */
	messages: AgentMessage[];
};

/**
 * 订阅 `Agent` 的事件流，持续记录事件类型、逐段透传流式文本增量，并汇总每条助手回复。
 * 与单次 `agent.prompt()` 解耦：调用方在会话开始时调用一次，退出时再调用返回的 `unsubscribe()`。
 * @param agent 已配置好模型和 `streamFn` 的 `Agent` 实例。
 * @param onDelta 收到助手流式文本增量时的可选回调。
 * @returns 包含事件记录、回复列表和 `unsubscribe()` 的观察器对象。
 */
export function observeAgent(
	agent: Agent,
	onDelta?: (delta: string) => void,
): AgentObserver {
	// 1. 准备 eventTypes、replies 与当前正在生成的 currentReply，调用 agent.subscribe() 注册一次监听器：
	//    - 每收到事件就把 event.type 追加进 eventTypes；
	//    - 当 event.type === "message_update" 且 event.assistantMessageEvent.type === "text_delta" 时，
	//      把 delta 累加进 currentReply，并调用 onDelta?.(delta)；
	//    - 当 event.type === "message_end" 且 event.message.role === "assistant" 时，
	//      把 currentReply 推入 replies，并把 currentReply 重置为空字符串。
	const eventTypes: AgentEvent["type"][] = [];
	const replies: string[] = [];
	let currentReply = "";

	const unsubscribe = agent.subscribe((event) => {
		eventTypes.push(event.type);
		if (
			event.type === "message_update" &&
			event.assistantMessageEvent.type === "text_delta"
		) {
			currentReply += event.assistantMessageEvent.delta;
			onDelta?.(event.assistantMessageEvent.delta);
		}
		if (event.type === "message_end" && event.message.role === "assistant") {
			replies.push(currentReply);
			currentReply = "";
		}
	});

	// 2. 返回 { eventTypes, replies, unsubscribe }。
	return { eventTypes, replies, unsubscribe };
}

/**
 * 在同一个 `Agent` 上顺序执行多轮对话：整段会话只订阅一次事件，结束后统一取消订阅。
 * @param agent 已配置好模型和 `streamFn` 的 `Agent` 实例。
 * @param prompts 按顺序发送的用户输入列表。
 * @param onDelta 每次收到文本增量时的可选回调。
 * @returns 整段会话的事件记录、助手回复列表以及最终的 `agent.state.messages`。
 */
export async function runConversation(
	agent: Agent,
	prompts: readonly string[],
	onDelta?: (delta: string) => void,
): Promise<ConversationResult> {
	const observer = observeAgent(agent, onDelta);
	try {
		for (const prompt of prompts) {
			await agent.prompt(prompt);
		}
	} finally {
		observer.unsubscribe();
	}
	return {
		eventTypes: observer.eventTypes,
		replies: observer.replies,
		messages: [...agent.state.messages],
	};
}
