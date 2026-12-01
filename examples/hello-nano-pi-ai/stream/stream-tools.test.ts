import {
	type AssistantMessageEvent,
	type Context,
	type FetchFunction,
	type Model,
	ollamaChatApi,
	openAICompletionsApi,
} from "nano-pi-ai";
import { obj, str } from "nano-pi-schema";
import { describe, expect, it } from "vitest";

const testModel: Model<"openai-completions"> = {
	id: "deepseek-flash",
	api: "openai-completions",
	provider: "deepseek",
	baseUrl: "https://api.deepseek.com/v1",
};

const stockContext: Context = {
	messages: [
		{ role: "user", content: "请查 KB-75 和 MOUSE-02 库存。", timestamp: 1 },
	],
	tools: [
		{
			name: "lookup_stock",
			description: "按 SKU 查询库存。",
			parameters: obj({ sku: str() }),
		},
	],
};

/** 构造返回多条 SSE 事件的模拟 fetch。 */
function mockSSE(chunks: unknown[]): FetchFunction {
	const encoder = new TextEncoder();
	return async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				for (const chunk of chunks) {
					controller.enqueue(
						encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`),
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
	};
}

describe("流式工具调用事件", () => {
	it.skip("按 index 拼接多个并发工具调用的参数碎片并依次发出 toolcall_* 事件", async () => {
		const fetch = mockSSE([
			{
				choices: [
					{
						delta: {
							tool_calls: [
								{
									index: 0,
									id: "call_1",
									type: "function",
									function: { name: "lookup_stock", arguments: '{"sku":' },
								},
							],
						},
					},
				],
			},
			{
				choices: [
					{
						delta: {
							tool_calls: [{ index: 0, function: { arguments: '"KB-75"}' } }],
						},
					},
				],
			},
			{
				choices: [
					{
						delta: {
							tool_calls: [
								{
									index: 1,
									id: "call_2",
									type: "function",
									function: {
										name: "lookup_stock",
										arguments: '{"sku":"MOUSE-02"}',
									},
								},
							],
						},
						finish_reason: "tool_calls",
					},
				],
			},
		]);

		const events: AssistantMessageEvent[] = [];
		const stream = openAICompletionsApi().stream(testModel, stockContext, {
			apiKey: "test-key",
			fetch,
		});
		for await (const event of stream) {
			events.push(event);
		}
		const final = await stream.result();

		expect(events.map((event) => event.type)).toEqual([
			"start",
			"toolcall_start",
			"toolcall_delta",
			"toolcall_delta",
			"toolcall_start",
			"toolcall_delta",
			"toolcall_end",
			"toolcall_end",
			"done",
		]);
		expect(final.stopReason).toBe("toolUse");
		expect(final.content).toEqual([
			{
				type: "toolCall",
				id: "call_1",
				name: "lookup_stock",
				arguments: { sku: "KB-75" },
			},
			{
				type: "toolCall",
				id: "call_2",
				name: "lookup_stock",
				arguments: { sku: "MOUSE-02" },
			},
		]);
	});

	it.skip("文本与工具调用混排时先结束文本块，再按正确 contentIndex 推送工具调用", async () => {
		const fetch = mockSSE([
			{ choices: [{ delta: { content: "我来帮你查一下。" } }] },
			{
				choices: [
					{
						delta: {
							tool_calls: [
								{
									index: 0,
									id: "call_kb",
									type: "function",
									function: {
										name: "lookup_stock",
										arguments: '{"sku":"KB-75"}',
									},
								},
							],
						},
						finish_reason: "tool_calls",
					},
				],
			},
		]);

		const events: AssistantMessageEvent[] = [];
		const stream = openAICompletionsApi().stream(testModel, stockContext, {
			apiKey: "test-key",
			fetch,
		});
		for await (const event of stream) {
			events.push(event);
		}
		const final = await stream.result();

		expect(events.map((event) => event.type)).toEqual([
			"start",
			"text_start",
			"text_delta",
			"text_end",
			"toolcall_start",
			"toolcall_delta",
			"toolcall_end",
			"done",
		]);
		const endEvent = events.find((event) => event.type === "toolcall_end");
		expect(endEvent?.type === "toolcall_end" ? endEvent.contentIndex : -1).toBe(
			1,
		);
		expect(final.content).toEqual([
			{ type: "text", text: "我来帮你查一下。" },
			{
				type: "toolCall",
				id: "call_kb",
				name: "lookup_stock",
				arguments: { sku: "KB-75" },
			},
		]);
	});

	it.skip("流式拼接出的参数不是合法 JSON 时收敛为 error 事件", async () => {
		const fetch = mockSSE([
			{
				choices: [
					{
						delta: {
							tool_calls: [
								{
									index: 0,
									id: "call_broken",
									type: "function",
									function: { name: "lookup_stock", arguments: '{"sku":' },
								},
							],
						},
						finish_reason: "tool_calls",
					},
				],
			},
		]);

		const events: AssistantMessageEvent[] = [];
		const stream = openAICompletionsApi().stream(testModel, stockContext, {
			apiKey: "test-key",
			fetch,
		});
		for await (const event of stream) {
			events.push(event);
		}
		const final = await stream.result();

		expect(events.at(-1)?.type).toBe("error");
		expect(final.stopReason).toBe("error");
		expect(final.errorMessage).toContain("lookup_stock");
	});

	it.skip("ollamaChatApi 支持流式工具调用与多轮 tool 消息回传", async () => {
		const ollamaModel: Model<"ollama-chat"> = {
			id: "qwen3:8b",
			api: "ollama-chat",
			provider: "ollama",
			baseUrl: "http://localhost:11434",
		};
		const encoder = new TextEncoder();
		const bodies: Record<string, unknown>[] = [];
		const turns: unknown[][] = [
			[
				{
					message: {
						role: "assistant",
						content: "",
						tool_calls: [
							{
								function: { name: "lookup_stock", arguments: { sku: "KB-75" } },
							},
						],
					},
					done: false,
				},
				{
					message: { role: "assistant", content: "" },
					done: true,
					done_reason: "stop",
				},
			],
			[
				{
					message: { role: "assistant", content: "KB-75 还有 7 件。" },
					done: false,
				},
				{
					message: { role: "assistant", content: "" },
					done: true,
					done_reason: "stop",
				},
			],
		];
		let turnIndex = 0;
		const fetch: FetchFunction = async (_input, init) => {
			bodies.push(
				JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
			);
			const lines = turns[turnIndex++] ?? [];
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
		};

		// 第一轮：发送 tools，解析对象形式的 arguments 并为缺失 id 兜底，stopReason 应为 toolUse。
		const events: AssistantMessageEvent[] = [];
		const firstStream = ollamaChatApi().stream(ollamaModel, stockContext, {
			fetch,
		});
		for await (const event of firstStream) {
			events.push(event);
		}
		const firstReply = await firstStream.result();

		expect(bodies[0]?.tools).toHaveLength(1);
		expect(events.map((event) => event.type)).toEqual([
			"start",
			"toolcall_start",
			"toolcall_delta",
			"toolcall_end",
			"done",
		]);
		expect(firstReply.stopReason).toBe("toolUse");
		expect(firstReply.content).toEqual([
			{
				type: "toolCall",
				id: "ollama_call_0",
				name: "lookup_stock",
				arguments: { sku: "KB-75" },
			},
		]);

		// 第二轮：回传带对象 arguments 的 assistant.tool_calls 与 role: "tool"。
		const secondContext: Context = {
			...stockContext,
			messages: [
				...stockContext.messages,
				firstReply,
				{
					role: "toolResult",
					toolCallId: "ollama_call_0",
					toolName: "lookup_stock",
					content: [{ type: "text", text: '{"sku":"KB-75","quantity":7}' }],
					isError: false,
					timestamp: 2,
				},
			],
		};
		const secondReply = await ollamaChatApi()
			.stream(ollamaModel, secondContext, { fetch })
			.result();
		expect(bodies[1]?.messages).toEqual([
			{ role: "user", content: "请查 KB-75 和 MOUSE-02 库存。" },
			{
				role: "assistant",
				content: "",
				tool_calls: [
					{ function: { name: "lookup_stock", arguments: { sku: "KB-75" } } },
				],
			},
			{
				role: "tool",
				tool_name: "lookup_stock",
				content: '{"sku":"KB-75","quantity":7}',
			},
		]);
		expect(secondReply.content).toEqual([
			{ type: "text", text: "KB-75 还有 7 件。" },
		]);
	});
});
