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

it.skip("openAIResponsesApi 把上下文转成 instructions/input 并解析多个文本块与停止原因", async () => {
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
			stream: false,
		});

		return Response.json({
			status: "incomplete",
			incomplete_details: { reason: "max_output_tokens" },
			output: [
				{
					type: "reasoning",
					summary: [
						{ type: "summary_text", text: "白茶产区以福鼎和政和为主。" },
					],
				},
				{
					type: "message",
					role: "assistant",
					content: [
						{ type: "output_text", text: "主要产自福建福鼎，" },
						{ type: "output_text", text: "以及政和一带。" },
					],
				},
			],
		});
	};

	const api = openAIResponsesApi();
	const reply = await api.complete(responsesModel, multiTurnContext, {
		apiKey: "resp-key",
		fetch: fakeFetch,
	});
	expect(reply).toEqual({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "白茶产区以福鼎和政和为主。" },
			{ type: "text", text: "主要产自福建福鼎，" },
			{ type: "text", text: "以及政和一带。" },
		],
		api: "openai-responses",
		provider: "openai",
		model: "gpt-5-mini",
		stopReason: "length",
		timestamp: expect.any(Number),
	});
});

it.skip("openAIResponsesApi 在缺少 apiKey 或服务限流时报错", async () => {
	const api = openAIResponsesApi();
	await expect(
		api.complete(responsesModel, multiTurnContext, {}),
	).rejects.toThrow("apiKey");

	const fakeFetch: FetchFunction = async () =>
		new Response(null, { status: 429 });
	await expect(
		api.complete(responsesModel, multiTurnContext, {
			apiKey: "resp-key",
			fetch: fakeFetch,
		}),
	).rejects.toThrow("429");
});

it.skip("ollamaChatApi 支持免密钥多轮请求并解析 message.content 与 done_reason", async () => {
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
			stream: false,
		});

		return Response.json({
			message: {
				role: "assistant",
				thinking: "回忆福建白茶产区。",
				content: "主要产自福建福鼎一带。",
			},
			done_reason: "stop",
		});
	};

	const api = ollamaChatApi();
	const reply = await api.complete(ollamaModel, multiTurnContext, {
		fetch: fakeFetch,
	});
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
	await expect(
		api.complete(ollamaModel, multiTurnContext, { fetch: errorFetch }),
	).rejects.toThrow("500");
});

it.skip("在同一个 Models 中同时登记混合协议 provider 与免密钥 Ollama provider", async () => {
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
			return Response.json({
				choices: [
					{ message: { role: "assistant", content: "来自 Completions" } },
				],
			});
		}
		if (request.url.endsWith("/responses")) {
			return Response.json({
				status: "completed",
				output: [
					{
						type: "message",
						role: "assistant",
						content: [{ type: "output_text", text: "来自 Responses" }],
					},
				],
			});
		}
		return Response.json({
			message: { role: "assistant", content: "来自 Ollama" },
			done_reason: "stop",
		});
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
