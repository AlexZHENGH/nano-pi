import {
	type AgentEvent,
	agentLoop,
	defaultConvertToLlm,
} from "nano-pi-agent-core";
import { readCompatibleModel } from "../shared/compatible-model.ts";

/** 将每条事件格式化为带关键载荷的摘要行，便于直接观察完整事件流。 */
function formatEvent(event: AgentEvent): string {
	switch (event.type) {
		case "agent_start":
		case "turn_start":
			return event.type;
		case "message_start":
			return `message_start (role=${event.message.role})`;
		case "message_update": {
			const sub = event.assistantMessageEvent;
			if (sub.type === "text_delta") {
				return `message_update (text_delta=${JSON.stringify(sub.delta)})`;
			}
			return `message_update (${sub.type})`;
		}
		case "message_end":
			if (event.message.role === "user") {
				return `message_end (role=user, text=${JSON.stringify(event.message.content)})`;
			}
			if (event.message.role === "assistant") {
				return `message_end (role=assistant, stopReason=${event.message.stopReason})`;
			}
			return `message_end (role=${event.message.role})`;
		case "turn_end":
			return `turn_end (toolResults=${event.toolResults.length})`;
		case "agent_end":
			return `agent_end (newMessages=${event.messages.length})`;
		case "tool_execution_start":
		case "tool_execution_update":
		case "tool_execution_end":
			return `${event.type} (${event.toolName})`;
	}
}

const { models, model } = readCompatibleModel(process.env);
const promptText = "用一句话介绍白茶。";

console.log(`[User] ${promptText}`);
process.stdout.write("[Assistant] ");

const stream = agentLoop(
	[{ role: "user", content: promptText, timestamp: Date.now() }],
	{
		systemPrompt: "你是简洁友好的中文助手，回答尽量保持在一句话以内。",
		messages: [],
	},
	{
		model,
		convertToLlm: defaultConvertToLlm,
	},
	undefined,
	models.streamSimple.bind(models),
);

const eventLines: string[] = [];
for await (const event of stream) {
	eventLines.push(formatEvent(event));
	if (
		event.type === "message_update" &&
		event.assistantMessageEvent.type === "text_delta"
	) {
		process.stdout.write(event.assistantMessageEvent.delta);
	}
}

await stream.result();
console.log("\n\n[Events]");
for (const line of eventLines) {
	console.log(`  ${line}`);
}
