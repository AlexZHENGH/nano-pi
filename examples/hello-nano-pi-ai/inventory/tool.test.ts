import {
	type Context,
	createModels,
	createProvider,
	type FetchFunction,
	type Model,
	openAICompletionsApi,
	type Tool,
	type ToolCall,
	validateToolCall,
} from "nano-pi-ai";
import { obj, str } from "nano-pi-schema";
import { describe, expect, it } from "vitest";
import { getStock } from "./stock.ts";
import { answerStockQuestion } from "./tool.ts";

const testModel: Model<"openai-completions"> = {
	id: "deepseek-flash",
	api: "openai-completions",
	provider: "deepseek",
	baseUrl: "https://api.deepseek.com/v1",
};

/** 创建返回 SSE 流响应的本地模拟 fetch，并记录每次发出的请求体。 */
function createMockStreamFetch(turns: unknown[][]): {
	fetch: FetchFunction;
	bodies: Record<string, unknown>[];
} {
	const bodies: Record<string, unknown>[] = [];
	const encoder = new TextEncoder();
	let index = 0;
	const fetch: FetchFunction = async (_input, init) => {
		bodies.push(
			JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
		);
		const chunks = turns[index++] ?? [];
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
	return { fetch, bodies };
}

describe("工具调用与参数校验", () => {
	it("validateToolCall 校验合法参数并拦截未知工具或非法字段", () => {
		const tools: Tool[] = [
			{
				name: "lookup_stock",
				description: "按 SKU 查询库存。",
				parameters: obj({ sku: str({ minLength: 1 }) }),
			},
		];

		const validCall: ToolCall = {
			type: "toolCall",
			id: "call_1",
			name: "lookup_stock",
			arguments: { sku: "KB-75" },
		};
		expect(validateToolCall(tools, validCall)).toEqual({ sku: "KB-75" });

		// 缺少必填字段时应抛出包含字段路径的错误。
		const invalidCall: ToolCall = {
			type: "toolCall",
			id: "call_2",
			name: "lookup_stock",
			arguments: {},
		};
		expect(() => validateToolCall(tools, invalidCall)).toThrow(/sku/);

		// 调用未声明的工具名时应抛出明确错误。
		const unknownCall: ToolCall = {
			type: "toolCall",
			id: "call_3",
			name: "delete_all",
			arguments: {},
		};
		expect(() => validateToolCall(tools, unknownCall)).toThrow(/delete_all/);
	});

	it.skip("openAICompletionsApi 通过 stream().result() 发送 tools 并解析 tool_calls 与 toolUse", async () => {
		const { fetch, bodies } = createMockStreamFetch([
			[
				{
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										id: "call_kb",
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
							finish_reason: "tool_calls",
						},
					],
				},
			],
		]);

		const context: Context = {
			messages: [{ role: "user", content: "查一下 KB-75 库存", timestamp: 1 }],
			tools: [
				{
					name: "lookup_stock",
					description: "按 SKU 查询库存。",
					parameters: obj({ sku: str() }),
				},
			],
		};

		const reply = await openAICompletionsApi()
			.stream(testModel, context, { apiKey: "test-key", fetch })
			.result();

		// 请求体应按 Chat Completions 格式携带 tools 数组。
		expect(bodies[0]?.tools).toEqual([
			{
				type: "function",
				function: {
					name: "lookup_stock",
					description: "按 SKU 查询库存。",
					parameters: {
						type: "object",
						properties: { sku: { type: "string" } },
						required: ["sku"],
						additionalProperties: false,
					},
				},
			},
		]);

		// 响应应被规范化为 ToolCall 内容块与 stopReason: "toolUse"。
		expect(reply.stopReason).toBe("toolUse");
		expect(reply.content).toEqual([
			{
				type: "toolCall",
				id: "call_kb",
				name: "lookup_stock",
				arguments: { sku: "KB-75" },
			},
		]);
	});

	it.skip("openAICompletionsApi 多轮回传 assistant.tool_calls 与 role: tool", async () => {
		const { fetch, bodies } = createMockStreamFetch([
			[
				{ choices: [{ delta: { content: "KB-75 当前还有 7 件。" } }] },
				{ choices: [{ delta: {}, finish_reason: "stop" }] },
			],
		]);

		const context: Context = {
			messages: [
				{ role: "user", content: "查一下 KB-75 库存", timestamp: 1 },
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "call_kb",
							name: "lookup_stock",
							arguments: { sku: "KB-75" },
						},
					],
					api: "openai-completions",
					provider: "deepseek",
					model: "deepseek-flash",
					stopReason: "toolUse",
					timestamp: 2,
				},
				{
					role: "toolResult",
					toolCallId: "call_kb",
					toolName: "lookup_stock",
					content: [{ type: "text", text: '{"sku":"KB-75","quantity":7}' }],
					isError: false,
					timestamp: 3,
				},
			],
		};

		const reply = await openAICompletionsApi()
			.stream(testModel, context, { apiKey: "test-key", fetch })
			.result();

		expect(bodies[0]?.messages).toEqual([
			{ role: "user", content: "查一下 KB-75 库存" },
			{
				role: "assistant",
				content: null,
				tool_calls: [
					{
						id: "call_kb",
						type: "function",
						function: {
							name: "lookup_stock",
							arguments: '{"sku":"KB-75"}',
						},
					},
				],
			},
			{
				role: "tool",
				tool_call_id: "call_kb",
				content: '{"sku":"KB-75","quantity":7}',
			},
		]);
		expect(reply.stopReason).toBe("stop");
		expect(reply.content).toEqual([
			{ type: "text", text: "KB-75 当前还有 7 件。" },
		]);
	});

	it.skip("answerStockQuestion 经由 models.complete() 跑通完整库存查询并在参数非法时中止", async () => {
		// 场景一：两轮正常交互（一轮同时流式调用两个工具，第二轮汇总回复）。
		const okMock = createMockStreamFetch([
			[
				{
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										id: "call_1",
										type: "function",
										function: {
											name: "lookup_stock",
											arguments: '{"sku":"KB-75"}',
										},
									},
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
			],
			[
				{
					choices: [
						{
							delta: {
								content: "KB-75 还有 7 件，MOUSE-02 目前无货（0 件）。",
							},
						},
					],
				},
				{ choices: [{ delta: {}, finish_reason: "stop" }] },
			],
		]);

		const baseApi = openAICompletionsApi();
		const createTestModels = (fetchFn: FetchFunction) => {
			const models = createModels();
			models.setProvider(
				createProvider({
					id: testModel.provider,
					models: [testModel],
					api: {
						stream: (m, ctx, opts) =>
							baseApi.stream(m, ctx, { ...opts, fetch: fetchFn }),
					},
					auth: {
						apiKey: {
							name: "mock",
							resolve: async () => ({ auth: { apiKey: "test-key" } }),
						},
					},
				}),
			);
			return models;
		};

		const lines: string[] = [];
		await answerStockQuestion(
			createTestModels(okMock.fetch),
			testModel,
			"请查 KB-75 和 MOUSE-02 的库存。",
			getStock,
			(line) => lines.push(line),
		);

		expect(okMock.bodies).toHaveLength(2);
		expect(lines).toContain('[Tool Result] {"sku":"KB-75","quantity":7}');
		expect(lines).toContain('[Tool Result] {"sku":"MOUSE-02","quantity":0}');
		expect(lines.at(-1)).toBe(
			"[Assistant] KB-75 还有 7 件，MOUSE-02 目前无货（0 件）。",
		);

		// 场景二：模型传回非法参数（缺少 sku）时，validateToolCall 拦截并在第一轮后中止。
		const badMock = createMockStreamFetch([
			[
				{
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										id: "call_bad",
										type: "function",
										function: {
											name: "lookup_stock",
											arguments: '{"code":"KB-75"}',
										},
									},
								],
							},
							finish_reason: "tool_calls",
						},
					],
				},
			],
		]);

		const badLines: string[] = [];
		await answerStockQuestion(
			createTestModels(badMock.fetch),
			testModel,
			"请查 KB-75 的库存。",
			getStock,
			(line) => badLines.push(line),
		);

		expect(badMock.bodies).toHaveLength(1);
		expect(badLines.at(-1)).toContain("库存工具参数校验失败");
		expect(badLines.at(-1)).toContain("sku");
	});
});
