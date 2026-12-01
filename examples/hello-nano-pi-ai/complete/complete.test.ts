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

/** 构造返回 SSE 字节流的本地 Response。 */
function sseResponse(events: unknown[]): Response {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const event of events) {
				controller.enqueue(
					encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
				);
			}
			controller.enqueue(encoder.encode("data: [DONE]\n\n"));
			controller.close();
		},
	});
	return new Response(body, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

it("把多轮上下文转成 Chat Completions 流式请求并还原完整助手消息", async () => {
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
			stream: true,
		});

		return sseResponse([
			{ choices: [{ delta: { content: "主要产自福建福鼎一带。" } }] },
			{ choices: [{ delta: {}, finish_reason: "stop" }] },
		]);
	};

	const api = openAICompletionsApi();
	const reply = await api
		.stream(model, context, { apiKey: "test-key", fetch: fakeFetch })
		.result();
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

it("服务限流时通过 error 结果报告 HTTP 状态码", async () => {
	// 统一走 stream().result() 后，HTTP 429 收敛为 stopReason: "error" 的助手消息。
	const fakeFetch: FetchFunction = async () =>
		new Response(null, { status: 429 });

	const api = openAICompletionsApi();
	const reply = await api
		.stream(model, context, { apiKey: "test-key", fetch: fakeFetch })
		.result();
	expect(reply.stopReason).toBe("error");
	expect(reply.errorMessage).toContain("429");
});

it("把 reasoning_content 解析为 thinking 内容块", async () => {
	const fakeFetch: FetchFunction = async () => {
		const payload = [
			'data: {"choices":[{"delta":{"role":"assistant","reasoning_content":"白茶的核心产区在福建福鼎。"}}]}\n\n',
			'data: {"choices":[{"delta":{"content":"主要产自福建福鼎一带。"},"finish_reason":"stop"}]}\n\n',
			"data: [DONE]\n\n",
		].join("");
		return new Response(payload, {
			headers: { "Content-Type": "text/event-stream" },
		});
	};

	const api = openAICompletionsApi();
	const reply = await api
		.stream(model, context, {
			apiKey: "test-key",
			fetch: fakeFetch,
		})
		.result();
	expect(reply.content).toEqual([
		{ type: "thinking", thinking: "白茶的核心产区在福建福鼎。" },
		{ type: "text", text: "主要产自福建福鼎一带。" },
	]);
});
