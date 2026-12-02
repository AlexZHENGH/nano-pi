import type { Agent, AgentEvent, AgentMessage } from "nano-pi-agent-core";

/**
 * 挂在 `Agent` 上的长期事件观察器。
 * 在整段会话开始时订阅一次，退出时由调用方调用 `unsubscribe()` 统一清理，与单次 `agent.prompt()` 解耦。
 */
export type AgentObserver = {
	eventTypes: AgentEvent["type"][];
	replies: string[];
	unsubscribe: () => void;
};

/** 连续多轮对话结束后的完整结果。 */
export type ConversationResult = {
	eventTypes: AgentEvent["type"][];
	replies: string[];
	messages: AgentMessage[];
};

/**
 * 订阅 `Agent` 的事件流，记录事件类型、逐段透传流式文本增量，并汇总每条助手回复。
 * 与第 4.1 课的官方示例保持相同契约，用于对照验证自写的 `nano-pi-agent-core`。
 */
export function observeAgent(
	agent: Agent,
	onDelta?: (delta: string) => void,
): AgentObserver {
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

	return { eventTypes, replies, unsubscribe };
}

/** 在同一个 `Agent` 上顺序执行多轮对话，整段会话只订阅一次事件。 */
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
