import {
	type Context,
	type FetchFunction,
	type Model,
	openAICompletionsApi,
} from "nano-pi-ai";
import { expect, it } from "vitest";

const model: Model = {
	id: "test-model",
	api: "openai-completions",
	provider: "my-provider",
	baseUrl: "https://provider.example/v1/",
};

const context: Context = {
	systemPrompt: "回答保持在一句话以内。",
	messages: [
		{
			role: "user",
			content: "用一句话介绍白茶。",
			timestamp: 1_760_000_000_000,
		},
		{
			role: "assistant",
			content: [{ type: "text", text: "白茶工艺自然，茶汤清甜。" }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			stopReason: "stop",
			timestamp: 1_760_000_001_000,
		},
		{
			role: "user",
			content: "主要产自哪里？",
			timestamp: 1_760_000_002_000,
		},
	],
};

it.skip("把多轮上下文转成 Chat Completions 请求并还原完整助手消息", async () => {
	// 通过 options.fetch 注入本地实现，直接检查适配器发出的 HTTP Request。
	const fakeFetch: FetchFunction = async (input, init) => {
		const request = new Request(input, init);
		expect(request.url).toBe("https://provider.example/v1/chat/completions");
		expect(request.method).toBe("POST");
		expect(request.headers.get("authorization")).toBe("Bearer test-key");
		expect(request.headers.get("content-type")).toBe("application/json");
		expect(await request.json()).toEqual({
			model: "test-model",
			messages: [
				{ role: "system", content: "回答保持在一句话以内。" },
				{ role: "user", content: "用一句话介绍白茶。" },
				{ role: "assistant", content: "白茶工艺自然，茶汤清甜。" },
				{ role: "user", content: "主要产自哪里？" },
			],
			stream: false,
		});

		return Response.json({
			choices: [
				{
					message: { role: "assistant", content: "主要产自福建福鼎一带。" },
					finish_reason: "stop",
				},
			],
		});
	};

	const api = openAICompletionsApi();
	const reply = await api.complete(model, context, {
		apiKey: "test-key",
		fetch: fakeFetch,
	});
	expect(reply).toEqual({
		role: "assistant",
		content: [{ type: "text", text: "主要产自福建福鼎一带。" }],
		api: "openai-completions",
		provider: "my-provider",
		model: "test-model",
		stopReason: "stop",
		timestamp: expect.any(Number),
	});
});

it.skip("服务限流时报告 HTTP 状态码", async () => {
	// fetch 收到 HTTP 错误时仍会给出 Response，这里模拟没有正文的 429。
	const fakeFetch: FetchFunction = async () =>
		new Response(null, { status: 429 });

	const api = openAICompletionsApi();
	await expect(
		api.complete(model, context, { apiKey: "test-key", fetch: fakeFetch }),
	).rejects.toThrow("429");
});

it.skip("把 reasoning_content 解析为 thinking 内容块", async () => {
	const fakeFetch: FetchFunction = async () =>
		Response.json({
			choices: [
				{
					message: {
						role: "assistant",
						reasoning_content: "白茶的核心产区在福建福鼎。",
						content: "主要产自福建福鼎一带。",
					},
					finish_reason: "stop",
				},
			],
		});

	const api = openAICompletionsApi();
	const reply = await api.complete(model, context, {
		apiKey: "test-key",
		fetch: fakeFetch,
	});
	expect(reply.content).toEqual([
		{ type: "thinking", thinking: "白茶的核心产区在福建福鼎。" },
		{ type: "text", text: "主要产自福建福鼎一带。" },
	]);
});
