import { Agent } from "@earendil-works/pi-agent-core";
import {
	type Context,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { observeAgent, runConversation } from "./prompt.ts";

describe("pi-agent-core 对话与事件订阅", () => {
	it.skip("observeAgent 订阅一次即可记录完整生命周期事件，并在 unsubscribe 后停止接收", async () => {
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage("白茶工艺自然，茶汤清甜。"),
			fauxAssistantMessage("取消订阅后的回复。"),
		]);
		const models = createModels();
		models.setProvider(faux.provider);

		const agent = new Agent({
			initialState: {
				systemPrompt: "回答保持在一句话以内。",
				model: faux.getModel(),
			},
			streamFn: models.streamSimple.bind(models),
		});

		const chunks: string[] = [];
		const observer = observeAgent(agent, (delta) => chunks.push(delta));
		await agent.prompt("用一句话介绍白茶。");

		expect(observer.replies).toEqual(["白茶工艺自然，茶汤清甜。"]);
		expect(chunks.join("")).toBe("白茶工艺自然，茶汤清甜。");
		expect(observer.eventTypes[0]).toBe("agent_start");
		expect(observer.eventTypes[1]).toBe("turn_start");
		expect(observer.eventTypes).toContain("message_start");
		expect(observer.eventTypes).toContain("message_update");
		expect(observer.eventTypes).toContain("message_end");
		expect(observer.eventTypes.at(-2)).toBe("turn_end");
		expect(observer.eventTypes.at(-1)).toBe("agent_end");

		// 调用 unsubscribe() 后，后续 prompt 不应再写入该 observer 或触发回调。
		observer.unsubscribe();
		const eventCount = observer.eventTypes.length;
		const chunkCount = chunks.length;
		await agent.prompt("继续。");
		expect(observer.eventTypes).toHaveLength(eventCount);
		expect(chunks).toHaveLength(chunkCount);
	});

	it.skip("runConversation 在一次订阅下完成两轮对话并自动携带第一轮历史", async () => {
		const receivedContexts: Context[] = [];
		const faux = fauxProvider();
		faux.setResponses([
			(context) => {
				receivedContexts.push({ ...context, messages: [...context.messages] });
				return fauxAssistantMessage("白茶是微发酵茶，茶汤清甜。");
			},
			(context) => {
				receivedContexts.push({ ...context, messages: [...context.messages] });
				return fauxAssistantMessage("主要产自福建福鼎一带。");
			},
		]);
		const models = createModels();
		models.setProvider(faux.provider);

		const agent = new Agent({
			initialState: {
				systemPrompt: "回答保持在一句话以内。",
				model: faux.getModel(),
			},
			streamFn: models.streamSimple.bind(models),
		});

		const result = await runConversation(agent, [
			"用一句话介绍白茶。",
			"它主要产自哪里？",
		]);

		expect(result.replies).toEqual([
			"白茶是微发酵茶，茶汤清甜。",
			"主要产自福建福鼎一带。",
		]);

		// 两轮对话共享一次订阅，应依次记录两次完整的 agent_start / agent_end。
		expect(
			result.eventTypes.filter((type) => type === "agent_start"),
		).toHaveLength(2);
		expect(
			result.eventTypes.filter((type) => type === "agent_end"),
		).toHaveLength(2);

		// Agent 自动把两轮用户与助手消息写入 agent.state.messages。
		const roles = result.messages.map((message) => message.role);
		expect(roles.filter((role) => role === "user")).toHaveLength(2);
		expect(roles.filter((role) => role === "assistant")).toHaveLength(2);

		// 第二次模型请求应自动携带第一轮的用户问题与助手回复。
		expect(receivedContexts).toHaveLength(2);
		expect(
			receivedContexts[1]?.messages.filter(
				(message) => message.role === "user" || message.role === "assistant",
			),
		).toHaveLength(3);
	});
});
