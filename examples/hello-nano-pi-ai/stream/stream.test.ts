import {
	type Context,
	createModels,
	createProvider,
	type FetchFunction,
	type Model,
	ollamaChatApi,
	openAICompletionsApi,
	openAIResponsesApi,
	parseNDJSON,
	parseSSE,
} from "nano-pi-ai";
import { expect, it } from "vitest";

const encoder = new TextEncoder();

/** 把若干字节分片拼成 ReadableStream，用于模拟真实网络的任意位置拆包。 */
function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(chunk);
			}
			controller.close();
		},
	});
}

const context: Context = {
	messages: [
		{
			role: "user",
			content: "用一句话介绍白茶。",
			timestamp: 1_760_000_000_000,
		},
	],
};

it.skip("parseSSE 与 parseNDJSON 能正确处理跨 chunk 拆包和多字节中文字符", async () => {
	// 故意把中文字符的 UTF-8 字节拆在两个 chunk 边界上，验证 TextDecoder({ stream: true })。
	const sseBytes = encoder.encode(
		'data: {"text":"白茶"}\r\n\r\ndata: {"text":"清甜"}\n\ndata: [DONE]\n\ndata: {"ignored":true}\n',
	);
	const sseMid = 18;
	const ssePayloads: string[] = [];
	for await (const data of parseSSE(
		streamFromChunks([sseBytes.subarray(0, sseMid), sseBytes.subarray(sseMid)]),
	)) {
		ssePayloads.push(data);
	}
	expect(ssePayloads).toEqual(['{"text":"白茶"}', '{"text":"清甜"}']);

	const ndjsonBytes = encoder.encode('{"part":"福鼎"}\n\n{"part":"白茶"}\n');
	const ndMid = 12;
	const ndItems: unknown[] = [];
	for await (const item of parseNDJSON(
		streamFromChunks([
			ndjsonBytes.subarray(0, ndMid),
			ndjsonBytes.subarray(ndMid),
		]),
	)) {
		ndItems.push(item);
	}
	expect(ndItems).toEqual([{ part: "福鼎" }, { part: "白茶" }]);
});

it.skip("openAICompletionsApi().stream() 按顺序发出标准事件并在结束后返回完整消息", async () => {
	const model: Model<"openai-completions"> = {
		id: "deepseek-flash",
		api: "openai-completions",
		provider: "deepseek",
		baseUrl: "https://api.deepseek.com/v1",
	};

	const sseText = [
		'data: {"choices":[{"delta":{"role":"assistant","reasoning_content":"先想白茶的特点。"}}]}\n\n',
		'data: {"choices":[{"delta":{"content":"白茶"}}]}\n\n',
		'data: {"choices":[{"delta":{"content":"清甜。"}}]}\n\n',
		'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
		"data: [DONE]\n\n",
	].join("");

	const fakeFetch: FetchFunction = async (input, init) => {
		const request = new Request(input, init);
		expect(request.url).toBe("https://api.deepseek.com/v1/chat/completions");
		expect((await request.json()).stream).toBe(true);
		const bytes = encoder.encode(sseText);
		return new Response(
			streamFromChunks([bytes.subarray(0, 40), bytes.subarray(40)]),
			{ headers: { "Content-Type": "text/event-stream" } },
		);
	};

	const stream = openAICompletionsApi().stream(model, context, {
		apiKey: "test-key",
		fetch: fakeFetch,
	});

	const types: string[] = [];
	const thinkingDeltas: string[] = [];
	const deltas: string[] = [];
	for await (const event of stream) {
		types.push(event.type);
		if (event.type === "thinking_delta") {
			thinkingDeltas.push(event.delta);
		}
		if (event.type === "text_delta") {
			deltas.push(event.delta);
		}
	}

	expect(types).toEqual([
		"start",
		"thinking_start",
		"thinking_delta",
		"thinking_end",
		"text_start",
		"text_delta",
		"text_delta",
		"text_end",
		"done",
	]);
	expect(thinkingDeltas).toEqual(["先想白茶的特点。"]);
	expect(deltas).toEqual(["白茶", "清甜。"]);
	expect(await stream.result()).toEqual({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "先想白茶的特点。" },
			{ type: "text", text: "白茶清甜。" },
		],
		api: "openai-completions",
		provider: "deepseek",
		model: "deepseek-flash",
		stopReason: "stop",
		timestamp: expect.any(Number),
	});
});

it.skip("ollamaChatApi().stream() 解析 NDJSON 流并产出标准事件序列", async () => {
	const model: Model<"ollama-chat"> = {
		id: "qwen3:8b",
		api: "ollama-chat",
		provider: "ollama",
		baseUrl: "http://localhost:11434",
	};

	const ndjsonText = [
		'{"message":{"role":"assistant","thinking":"回忆白茶风味。","content":""},"done":false}\n',
		'{"message":{"role":"assistant","content":"白茶"},"done":false}\n',
		'{"message":{"role":"assistant","content":"清甜。"},"done":false}\n',
		'{"message":{"role":"assistant","content":""},"done":true,"done_reason":"length"}\n',
	].join("");

	const fakeFetch: FetchFunction = async (input, init) => {
		const request = new Request(input, init);
		expect(request.url).toBe("http://localhost:11434/api/chat");
		expect(request.headers.get("authorization")).toBeNull();
		expect((await request.json()).stream).toBe(true);
		const bytes = encoder.encode(ndjsonText);
		return new Response(
			streamFromChunks([bytes.subarray(0, 35), bytes.subarray(35)]),
			{ headers: { "Content-Type": "application/x-ndjson" } },
		);
	};

	const stream = ollamaChatApi().stream(model, context, { fetch: fakeFetch });
	const thinkingDeltas: string[] = [];
	const deltas: string[] = [];
	for await (const event of stream) {
		if (event.type === "thinking_delta") {
			thinkingDeltas.push(event.delta);
		}
		if (event.type === "text_delta") {
			deltas.push(event.delta);
		}
	}

	expect(thinkingDeltas).toEqual(["回忆白茶风味。"]);
	expect(deltas).toEqual(["白茶", "清甜。"]);
	expect(await stream.result()).toEqual({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "回忆白茶风味。" },
			{ type: "text", text: "白茶清甜。" },
		],
		api: "ollama-chat",
		provider: "ollama",
		model: "qwen3:8b",
		stopReason: "length",
		timestamp: expect.any(Number),
	});
});

it.skip("models.stream() 支持 Responses 流式并在出错时通过 error 事件返回错误消息", async () => {
	const model: Model<"openai-responses"> = {
		id: "gpt-5-mini",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
	};

	const models = createModels();
	models.setProvider(
		createProvider({
			id: "openai",
			models: [model],
			api: openAIResponsesApi(),
			auth: {
				apiKey: {
					name: "OPENAI_API_KEY",
					resolve: async () => ({ auth: { apiKey: "oa-key" } }),
				},
			},
		}),
	);

	const sseText = [
		'data: {"type":"response.reasoning_summary_text.delta","delta":"想到意大利地标。"}\n\n',
		'data: {"type":"response.output_text.delta","delta":"罗马"}\n\n',
		'data: {"type":"response.output_text.delta","delta":"斗兽场。"}\n\n',
		'data: {"type":"response.completed","response":{"status":"completed"}}\n\n',
	].join("");

	const okFetch: FetchFunction = async () =>
		new Response(streamFromChunks([encoder.encode(sseText)]), {
			headers: { "Content-Type": "text/event-stream" },
		});

	const okStream = models.stream(model, context, { fetch: okFetch });
	const thinkingDeltas: string[] = [];
	const deltas: string[] = [];
	for await (const event of okStream) {
		if (event.type === "thinking_delta") thinkingDeltas.push(event.delta);
		if (event.type === "text_delta") deltas.push(event.delta);
	}
	expect(thinkingDeltas).toEqual(["想到意大利地标。"]);
	expect(deltas).toEqual(["罗马", "斗兽场。"]);
	expect((await okStream.result()).content).toEqual([
		{ type: "thinking", thinking: "想到意大利地标。" },
		{ type: "text", text: "罗马斗兽场。" },
	]);

	// HTTP 429 或未登记 provider 时不抛未捕获异常，而是通过 error 事件和 result() 返回错误状态。
	const failFetch: FetchFunction = async () =>
		new Response(null, { status: 429 });
	const failStream = models.stream(model, context, { fetch: failFetch });
	const failEvents: string[] = [];
	for await (const event of failStream) {
		failEvents.push(event.type);
	}
	expect(failEvents).toEqual(["error"]);
	const failResult = await failStream.result();
	expect(failResult.stopReason).toBe("error");
	expect(failResult.errorMessage).toContain("429");
});
