import {
	type AgentContext,
	type AgentEvent,
	agentLoop,
	defaultConvertToLlm,
	type StreamFn,
} from "nano-pi-agent-core";
import {
	type AssistantMessage,
	type Context,
	contentText,
	createAssistantMessageEventStream,
	createModels,
	createProvider,
	type Model,
	openAICompletionsApi,
	type UserMessage,
} from "nano-pi-ai";
import { describe, expect, it } from "vitest";

// 通过 TypeScript 声明合并为 AgentMessage 登记一条自定义的界面横幅消息，验证可扩展消息机制。
declare module "nano-pi-agent-core" {
	interface CustomAgentMessages {
		notice: {
			role: "notice";
			text: string;
			timestamp: number;
		};
	}
}

const TEST_MODEL: Model = {
	id: "mock-chat",
	name: "mock-chat",
	provider: "mock",
	api: "openai-completions",
	baseUrl: "https://example.invalid/v1",
};

/** 构造一条测试用的用户消息。 */
function createUserMessage(content: string): UserMessage {
	return { role: "user", content, timestamp: 1 };
}

/**
 * 构造一个按分片依次推送文本增量的离线 `StreamFn` 测试桩，
 * 同时记录发给模型的 `Context` 与 `AbortSignal`，便于断言转换管线与透传行为。
 */
function createScriptedStreamFn(chunks: string[]) {
	const capturedContexts: Context[] = [];
	const capturedSignals: (AbortSignal | undefined)[] = [];

	const streamFn: StreamFn = (model, context, options) => {
		capturedContexts.push(context);
		capturedSignals.push(options?.signal);

		const stream = createAssistantMessageEventStream();
		void (async () => {
			let text = "";
			const makePartial = (): AssistantMessage => ({
				role: "assistant",
				content: text ? [{ type: "text", text }] : [],
				api: model.api,
				provider: model.provider,
				model: model.id,
				stopReason: "stop",
				timestamp: 2,
			});

			stream.push({ type: "start", partial: makePartial() });
			stream.push({
				type: "text_start",
				contentIndex: 0,
				partial: makePartial(),
			});
			for (const chunk of chunks) {
				text += chunk;
				stream.push({
					type: "text_delta",
					contentIndex: 0,
					delta: chunk,
					partial: makePartial(),
				});
			}
			const finalMessage = makePartial();
			stream.push({
				type: "text_end",
				contentIndex: 0,
				content: text,
				partial: finalMessage,
			});
			stream.push({ type: "done", reason: "stop", message: finalMessage });
			stream.end();
		})();

		return stream;
	};

	return { streamFn, capturedContexts, capturedSignals };
}

describe("nano-pi-agent-core 无状态 agentLoop()", () => {
	it.skip("按完整生命周期顺序发出事件、累加文本增量，且不修改外部传入的 context.messages", async () => {
		const { streamFn } = createScriptedStreamFn([
			"白茶",
			"是不炒不揉的微发酵茶。",
		]);
		const originalHistory = [createUserMessage("之前的消息")];
		const context: AgentContext = {
			systemPrompt: "你是简洁的茶饮助手。",
			messages: [...originalHistory],
		};
		const prompt = createUserMessage("用一句话介绍白茶。");

		const stream = agentLoop(
			[prompt],
			context,
			{ model: TEST_MODEL, convertToLlm: defaultConvertToLlm },
			undefined,
			streamFn,
		);

		const eventTypes: AgentEvent["type"][] = [];
		const deltas: string[] = [];
		for await (const event of stream) {
			eventTypes.push(event.type);
			if (
				event.type === "message_update" &&
				event.assistantMessageEvent.type === "text_delta"
			) {
				deltas.push(event.assistantMessageEvent.delta);
			}
		}

		const newMessages = await stream.result();
		expect(eventTypes).toEqual([
			"agent_start",
			"turn_start",
			"message_start",
			"message_end",
			"message_start",
			"message_update",
			"message_update",
			"message_update",
			"message_update",
			"message_end",
			"turn_end",
			"agent_end",
		]);
		expect(deltas.join("")).toBe("白茶是不炒不揉的微发酵茶。");
		expect(newMessages).toHaveLength(2);
		expect(newMessages[0]).toEqual(prompt);
		expect(newMessages[1]?.role).toBe("assistant");
		if (newMessages[1]?.role === "assistant") {
			expect(contentText(newMessages[1].content)).toBe(
				"白茶是不炒不揉的微发酵茶。",
			);
		}
		// 确认无状态循环没有原地污染调用方的历史数组。
		expect(context.messages).toEqual(originalHistory);
	});

	it.skip("先执行 transformContext 裁剪历史，再由 convertToLlm 过滤自定义消息并透传 AbortSignal", async () => {
		const { streamFn, capturedContexts, capturedSignals } =
			createScriptedStreamFn(["收到"]);
		const controller = new AbortController();
		const seenByTransform: string[] = [];

		const context: AgentContext = {
			systemPrompt: "保持简短。",
			messages: [
				createUserMessage("第一条过旧消息"),
				{ role: "notice", text: "界面提示：已切换模型", timestamp: 1 },
			],
		};
		const prompt = createUserMessage("当前问题");

		const stream = agentLoop(
			[prompt],
			context,
			{
				model: TEST_MODEL,
				transformContext: async (messages) => {
					for (const message of messages) {
						seenByTransform.push(message.role);
					}
					// 丢弃第一条过旧用户消息，保留自定义 notice 与当前问题。
					return messages.slice(1);
				},
				convertToLlm: defaultConvertToLlm,
			},
			controller.signal,
			streamFn,
		);

		await stream.result();

		expect(seenByTransform).toEqual(["user", "notice", "user"]);
		expect(capturedContexts).toHaveLength(1);
		expect(capturedContexts[0]?.systemPrompt).toBe("保持简短。");
		// 经过 transformContext 裁剪与 defaultConvertToLlm 过滤后，只剩当前 user 消息。
		expect(capturedContexts[0]?.messages).toEqual([prompt]);
		expect(capturedSignals).toEqual([controller.signal]);
	});

	it("nano-pi-ai 的 models.streamSimple() 薄封装与 AbortSignal 取消透传可配合使用", async () => {
		const controller = new AbortController();
		let receivedSignal: AbortSignal | undefined;

		const models = createModels();
		models.setProvider(
			createProvider({
				id: TEST_MODEL.provider,
				models: [TEST_MODEL],
				api: openAICompletionsApi(),
				auth: {
					apiKey: {
						name: "test",
						resolve: async () => ({ auth: { apiKey: "test-key" } }),
					},
				},
			}),
		);

		const stream = models.streamSimple(
			TEST_MODEL,
			{ messages: [createUserMessage("你好")] },
			{
				signal: controller.signal,
				fetch: async (_url, init) => {
					receivedSignal = init?.signal ?? undefined;
					controller.abort();
					throw new DOMException("The operation was aborted.", "AbortError");
				},
			},
		);

		const reply = await stream.result();
		expect(receivedSignal).toBe(controller.signal);
		expect(reply.stopReason).toBe("aborted");
	});
});
