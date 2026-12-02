import { Agent, type StreamFn } from "nano-pi-agent-core";
import {
	type AssistantMessage,
	type Context,
	createAssistantMessageEventStream,
	createErrorAssistantMessage,
	type Model,
} from "nano-pi-ai";
import { describe, expect, it } from "vitest";
import { runConversation } from "./prompt.ts";

const TEST_MODEL: Model = {
	id: "mock-chat-v1",
	name: "mock-chat-v1",
	provider: "mock",
	api: "openai-completions",
	baseUrl: "https://example.invalid/v1",
};

const SECOND_MODEL: Model = {
	...TEST_MODEL,
	id: "mock-chat-v2",
	name: "mock-chat-v2",
};

/** 构造按轮次依次推送指定文本分片的离线 `StreamFn`，并记录每次请求看到的模型与上下文。 */
function createScriptedStreamFn(turns: string[][]) {
	let turnIndex = 0;
	const seenModels: string[] = [];
	const seenSystemPrompts: (string | undefined)[] = [];
	const seenContexts: Context[] = [];

	const streamFn: StreamFn = (model, context) => {
		seenModels.push(model.id);
		seenSystemPrompts.push(context.systemPrompt);
		seenContexts.push(context);

		const chunks = turns[turnIndex++] ?? ["默认回复"];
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
				timestamp: Date.now(),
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

	return { streamFn, seenModels, seenSystemPrompts, seenContexts };
}

describe("nano-pi-agent-core 有状态 Agent", () => {
	it.skip("多轮对话自动累积 messages 历史、同步流式状态并按顺序触发订阅事件", async () => {
		const { streamFn, seenContexts } = createScriptedStreamFn([
			["白茶", "是微发酵茶。"],
			["适合用", "85℃ 左右的温水冲泡。"],
		]);
		const agent = new Agent({
			initialState: {
				systemPrompt: "你是简洁的茶饮助手。",
				model: TEST_MODEL,
			},
			streamFn,
		});

		const deltas: string[] = [];
		const result = await runConversation(
			agent,
			["介绍一下白茶", "怎么冲泡？"],
			(delta) => {
				deltas.push(delta);
			},
		);

		expect(result.replies).toEqual([
			"白茶是微发酵茶。",
			"适合用85℃ 左右的温水冲泡。",
		]);
		expect(deltas.join("")).toBe("白茶是微发酵茶。适合用85℃ 左右的温水冲泡。");
		expect(result.messages.map((message) => message.role)).toEqual([
			"user",
			"assistant",
			"user",
			"assistant",
		]);
		// 第二轮发给模型的上下文应包含第一轮的 user 与 assistant 历史。
		expect(seenContexts[1]?.messages).toHaveLength(3);
		expect(agent.state.isStreaming).toBe(false);
		expect(agent.state.streamingMessage).toBeUndefined();
	});

	it.skip("运行中再次调用 prompt() 立即抛错，且运行中修改 model/systemPrompt 只在下一次 prompt() 生效", async () => {
		let releaseFirstTurn!: () => void;
		const firstTurnGate = new Promise<void>((resolve) => {
			releaseFirstTurn = resolve;
		});
		const seenModels: string[] = [];
		const seenSystemPrompts: (string | undefined)[] = [];

		const streamFn: StreamFn = (model, context) => {
			seenModels.push(model.id);
			seenSystemPrompts.push(context.systemPrompt);
			const stream = createAssistantMessageEventStream();
			const isFirst = seenModels.length === 1;

			void (async () => {
				if (isFirst) {
					await firstTurnGate;
				}
				const message: AssistantMessage = {
					role: "assistant",
					content: [{ type: "text", text: `reply-${seenModels.length}` }],
					api: model.api,
					provider: model.provider,
					model: model.id,
					stopReason: "stop",
					timestamp: Date.now(),
				};
				stream.push({ type: "start", partial: message });
				stream.push({ type: "done", reason: "stop", message });
				stream.end();
			})();

			return stream;
		};

		const agent = new Agent({
			initialState: { systemPrompt: "系统提示 A", model: TEST_MODEL },
			streamFn,
		});

		const firstRun = agent.prompt("第一句");
		expect(agent.state.isStreaming).toBe(true);
		// 运行中重入 prompt() 必须抛错。
		await expect(agent.prompt("重入消息")).rejects.toThrow();

		// 运行中修改 model 与 systemPrompt，不影响当前正在跑的快照，只影响下一轮。
		agent.state.model = SECOND_MODEL;
		agent.state.systemPrompt = "系统提示 B";

		releaseFirstTurn();
		await firstRun;
		await agent.waitForIdle();
		expect(agent.state.isStreaming).toBe(false);

		await agent.prompt("第二句");
		expect(seenModels).toEqual(["mock-chat-v1", "mock-chat-v2"]);
		expect(seenSystemPrompts).toEqual(["系统提示 A", "系统提示 B"]);
	});

	it.skip("abort() 通过 AbortSignal 中止当前运行并记录 errorMessage，reset() 清空历史与错误状态", async () => {
		let abortedObserved = false;

		const streamFn: StreamFn = (model, _context, options) => {
			const stream = createAssistantMessageEventStream();
			const emitAborted = () => {
				abortedObserved = true;
				const errorMessage = createErrorAssistantMessage(
					model,
					new Error("用户已取消本次请求"),
					"aborted",
				);
				stream.push({ type: "error", reason: "aborted", error: errorMessage });
				stream.end();
			};
			if (options?.signal?.aborted) {
				emitAborted();
			} else {
				options?.signal?.addEventListener("abort", emitAborted, { once: true });
			}
			return stream;
		};

		const agent = new Agent({
			initialState: { systemPrompt: "测试", model: TEST_MODEL },
			streamFn,
		});

		const running = agent.prompt("长任务");
		agent.abort();
		await running;

		expect(abortedObserved).toBe(true);
		expect(agent.state.isStreaming).toBe(false);
		expect(agent.state.errorMessage).toContain("用户已取消本次请求");
		expect(agent.state.messages).toHaveLength(2);

		agent.reset();
		expect(agent.state.messages).toEqual([]);
		expect(agent.state.errorMessage).toBeUndefined();
		expect(agent.state.isStreaming).toBe(false);
	});
});
