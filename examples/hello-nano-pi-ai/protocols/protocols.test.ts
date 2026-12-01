import {
	type Context,
	createModels,
	createProvider,
	type FetchFunction,
	type Model,
	ollamaChatApi,
	openAICompletionsApi,
	openAIResponsesApi,
} from "nano-pi-ai";
import { expect, it } from "vitest";

const responsesModel: Model<"openai-responses"> = {
	id: "gpt-5-mini",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1/",
};

const ollamaModel: Model<"ollama-chat"> = {
	id: "qwen3:8b",
	api: "ollama-chat",
	provider: "ollama",
	baseUrl: "http://localhost:11434/",
};

const multiTurnContext: Context = {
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
			api: "openai-responses",
			provider: "openai",
			model: "gpt-5-mini",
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

/** 构造 SSE 流响应。 */
function sseResponse(events: unknown[], withDone = true): Response {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const event of events) {
				controller.enqueue(
					encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
				);
			}
			if (withDone) {
				controller.enqueue(encoder.encode("data: [DONE]\n\n"));
			}
			controller.close();
		},
	});
	return new Response(body, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

/** 构造 NDJSON 流响应。 */
function ndjsonResponse(lines: unknown[]): Response {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const line of lines) {
				controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
			}
			controller.close();
		},
	});
	return new Response(body, {
		status: 200,
		headers: { "Content-Type": "application/x-ndjson" },
	});
}

it("openAIResponsesApi 把上下文转成 instructions/input 并解析流式文本与停止原因", async () => {
	const fakeFetch: FetchFunction = async (input, init) => {
		const request = new Request(input, init);
		expect(request.url).toBe("https://api.openai.com/v1/responses");
		expect(request.method).toBe("POST");
		expect(request.headers.get("authorization")).toBe("Bearer resp-key");
		expect(request.headers.get("content-type")).toBe("application/json");
		expect(await request.json()).toEqual({
			model: "gpt-5-mini",
			instructions: "回答保持在一句话以内。",
			input: [
				{ role: "user", content: "用一句话介绍白茶。" },
				{ role: "assistant", content: "白茶工艺自然，茶汤清甜。" },
				{ role: "user", content: "主要产自哪里？" },
			],
			stream: true,
		});

		return sseResponse(
			[
				{
					type: "response.reasoning_summary_text.delta",
					delta: "白茶产区以福鼎和政和为主。",
				},
				{ type: "response.output_text.delta", delta: "主要产自福建福鼎，" },
				{ type: "response.output_text.delta", delta: "以及政和一带。" },
				{
					type: "response.incomplete",
					response: {
						status: "incomplete",
						incomplete_details: { reason: "max_output_tokens" },
					},
				},
			],
			false,
		);
	};

	const api = openAIResponsesApi();
	const reply = await api
		.stream(responsesModel, multiTurnContext, {
			apiKey: "resp-key",
			fetch: fakeFetch,
		})
		.result();
	expect(reply).toEqual({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "白茶产区以福鼎和政和为主。" },
			{ type: "text", text: "主要产自福建福鼎，以及政和一带。" },
		],
		api: "openai-responses",
		provider: "openai",
		model: "gpt-5-mini",
		stopReason: "length",
		timestamp: expect.any(Number),
	});
});

it("openAIResponsesApi 在缺少 apiKey 或服务限流时返回 error 消息", async () => {
	const api = openAIResponsesApi();
	const noKey = await api.stream(responsesModel, multiTurnContext, {}).result();
	expect(noKey.stopReason).toBe("error");
	expect(noKey.errorMessage).toContain("apiKey");

	const fakeFetch: FetchFunction = async () =>
		new Response(null, { status: 429 });
	const rateLimited = await api
		.stream(responsesModel, multiTurnContext, {
			apiKey: "resp-key",
			fetch: fakeFetch,
		})
		.result();
	expect(rateLimited.stopReason).toBe("error");
	expect(rateLimited.errorMessage).toContain("429");
});

it("ollamaChatApi 支持免密钥多轮请求并解析 NDJSON 与 done_reason", async () => {
	const fakeFetch: FetchFunction = async (input, init) => {
		const request = new Request(input, init);
		expect(request.url).toBe("http://localhost:11434/api/chat");
		expect(request.method).toBe("POST");
		// 未提供 apiKey 时不应附带 Authorization 请求头。
		expect(request.headers.get("authorization")).toBeNull();
		expect(request.headers.get("content-type")).toBe("application/json");
		expect(await request.json()).toEqual({
			model: "qwen3:8b",
			messages: [
				{ role: "system", content: "回答保持在一句话以内。" },
				{ role: "user", content: "用一句话介绍白茶。" },
				{ role: "assistant", content: "白茶工艺自然，茶汤清甜。" },
				{ role: "user", content: "主要产自哪里？" },
			],
			stream: true,
		});

		return ndjsonResponse([
			{
				message: {
					role: "assistant",
					thinking: "回忆福建白茶产区。",
					content: "",
				},
				done: false,
			},
			{
				message: { role: "assistant", content: "主要产自福建福鼎一带。" },
				done: false,
			},
			{
				message: { role: "assistant", content: "" },
				done: true,
				done_reason: "stop",
			},
		]);
	};

	const api = ollamaChatApi();
	const reply = await api
		.stream(ollamaModel, multiTurnContext, { fetch: fakeFetch })
		.result();
	expect(reply).toEqual({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "回忆福建白茶产区。" },
			{ type: "text", text: "主要产自福建福鼎一带。" },
		],
		api: "ollama-chat",
		provider: "ollama",
		model: "qwen3:8b",
		stopReason: "stop",
		timestamp: expect.any(Number),
	});

	const errorFetch: FetchFunction = async () =>
		new Response(null, { status: 500 });
	const failed = await api
		.stream(ollamaModel, multiTurnContext, { fetch: errorFetch })
		.result();
	expect(failed.stopReason).toBe("error");
	expect(failed.errorMessage).toContain("500");
});

it("在同一个 Models 中同时登记混合协议 provider 与免密钥 Ollama provider", async () => {
	const deepseekChat: Model<"openai-completions"> = {
		id: "deepseek-flash",
		api: "openai-completions",
		provider: "deepseek",
		baseUrl: "https://api.deepseek.com/v1",
	};
	const deepseekResp: Model<"openai-responses"> = {
		id: "deepseek-flash",
		api: "openai-responses",
		provider: "deepseek",
		baseUrl: "https://api.deepseek.com/v1",
	};

	const models = createModels();
	models.setProvider(
		createProvider({
			id: "deepseek",
			models: [deepseekChat, deepseekResp],
			api: {
				"openai-completions": openAICompletionsApi(),
				"openai-responses": openAIResponsesApi(),
			},
			auth: {
				apiKey: {
					name: "DEEPSEEK_API_KEY",
					resolve: async () => ({ auth: { apiKey: "ds-secret" } }),
				},
			},
		}),
	);
	models.setProvider(
		createProvider({
			id: "ollama",
			models: [ollamaModel],
			api: ollamaChatApi(),
			auth: {
				apiKey: {
					name: "local-ollama",
					resolve: async () => ({ auth: {} }),
				},
			},
		}),
	);

	const visitedUrls: string[] = [];
	const fakeFetch: FetchFunction = async (input, init) => {
		const request = new Request(input, init);
		visitedUrls.push(request.url);
		if (request.url.endsWith("/chat/completions")) {
			return sseResponse([
				{ choices: [{ delta: { content: "来自 Completions" } }] },
				{ choices: [{ delta: {}, finish_reason: "stop" }] },
			]);
		}
		if (request.url.endsWith("/responses")) {
			return sseResponse(
				[
					{ type: "response.output_text.delta", delta: "来自 Responses" },
					{ type: "response.completed", response: { status: "completed" } },
				],
				false,
			);
		}
		return ndjsonResponse([
			{ message: { role: "assistant", content: "来自 Ollama" }, done: false },
			{
				message: { role: "assistant", content: "" },
				done: true,
				done_reason: "stop",
			},
		]);
	};

	const simpleContext: Context = {
		messages: [{ role: "user", content: "你好", timestamp: 1_760_000_000_000 }],
	};
	const r1 = await models.complete(deepseekChat, simpleContext, {
		fetch: fakeFetch,
	});
	const r2 = await models.complete(deepseekResp, simpleContext, {
		fetch: fakeFetch,
	});
	const r3 = await models.complete(ollamaModel, simpleContext, {
		fetch: fakeFetch,
	});

	expect(visitedUrls).toEqual([
		"https://api.deepseek.com/v1/chat/completions",
		"https://api.deepseek.com/v1/responses",
		"http://localhost:11434/api/chat",
	]);
	expect(r1.content).toEqual([{ type: "text", text: "来自 Completions" }]);
	expect(r2.content).toEqual([{ type: "text", text: "来自 Responses" }]);
	expect(r3.content).toEqual([{ type: "text", text: "来自 Ollama" }]);
});
