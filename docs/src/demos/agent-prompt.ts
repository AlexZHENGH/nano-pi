import { Agent, type AgentEvent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";

/** 网页演示返回的两轮事件序列与最终状态快照。 */
export type AgentDemoResult = {
	turns: { prompt: string; eventTypes: AgentEvent["type"][] }[];
	messages: AgentMessage[];
};

const demoPrompts = ["用一句话介绍白茶。", "它主要产自哪里？"] as const;

/** 短暂延迟，用来模拟交互式终端中输入与回复的节奏。 */
function pause(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 在浏览器与终端环境中离线演示两轮有状态 `Agent.prompt()` 对话。
 * 整段会话只订阅一次 `agent.subscribe()`，退出前统一取消订阅。
 * @param writeLine 向终端追加一整行输出。
 * @param write 向终端追加不换行的文本增量。
 * @returns 两轮事件序列和最终 `agent.state.messages`。
 */
export async function runAgentPromptDemo(
	writeLine: (line: string) => void,
	write: (text: string) => void,
): Promise<AgentDemoResult> {
	const faux = fauxProvider({
		tokensPerSecond: 60,
		tokenSize: { min: 1, max: 3 },
	});
	faux.setResponses([
		fauxAssistantMessage("白茶是微发酵茶，工艺自然，茶汤清甜。"),
		fauxAssistantMessage("它主要产自福建福鼎、政和一带。"),
	]);

	const models = createModels();
	models.setProvider(faux.provider);
	const model = faux.getModel();

	const agent = new Agent({
		initialState: {
			systemPrompt: "你是简洁友好的中文助手，回答保持在一句话以内。",
			model,
		},
		streamFn: models.streamSimple.bind(models),
	});

	writeLine("已启动多轮对话 Agent（会自动记住上下文并逐段流式输出）。");
	writeLine("内置命令：/history 查看消息条数 · /reset 清空历史 · /quit 退出");
	writeLine("");

	const turns: { prompt: string; eventTypes: AgentEvent["type"][] }[] = [];
	let currentEvents: AgentEvent["type"][] = [];

	// 整段会话只注册一次订阅，多轮 prompt 共享同一个监听器。
	const unsubscribe = agent.subscribe((event) => {
		currentEvents.push(event.type);
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
			write(event.assistantMessageEvent.delta);
		}
	});

	try {
		for (const prompt of demoPrompts) {
			currentEvents = [];
			await pause(350);
			writeLine(`[User] ${prompt}`);
			write("[Assistant] ");
			await agent.prompt(prompt);
			writeLine("");
			writeLine("");
			turns.push({ prompt, eventTypes: currentEvents });
		}
	} finally {
		unsubscribe();
	}

	await pause(350);
	writeLine("[User] /quit");
	writeLine("已退出对话。");

	return {
		turns,
		messages: [...agent.state.messages],
	};
}
