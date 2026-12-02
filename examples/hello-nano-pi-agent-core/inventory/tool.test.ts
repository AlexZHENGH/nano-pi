import { Agent, type AgentTool, type StreamFn } from "nano-pi-agent-core";
import {
	type AssistantMessage,
	contentText,
	createAssistantMessageEventStream,
	type Model,
	type ToolCall,
} from "nano-pi-ai";
import { obj, str } from "nano-pi-schema";
import { describe, expect, it } from "vitest";
import { lookupStock } from "./stock.ts";
import { createStockTool, observeToolAgent } from "./tool.ts";

const TEST_MODEL: Model = {
	id: "mock-tools",
	name: "mock-tools",
	provider: "mock",
	api: "openai-completions",
	baseUrl: "https://example.invalid/v1",
};

/** 构造一条按剧本发出工具调用或文本回复的离线 `StreamFn`。 */
function createToolScriptedStreamFn(
	turns: (
		| { type: "toolCalls"; calls: ToolCall[] }
		| { type: "text"; chunks: string[] }
	)[],
): StreamFn {
	let turnIndex = 0;

	return (model) => {
		const turn = turns[turnIndex++];
		const stream = createAssistantMessageEventStream();

		void (async () => {
			if (!turn || turn.type === "text") {
				const chunks = turn?.chunks ?? ["完成。"];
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
				return;
			}

			const finalMessage: AssistantMessage = {
				role: "assistant",
				content: turn.calls,
				api: model.api,
				provider: model.provider,
				model: model.id,
				stopReason: "toolUse",
				timestamp: Date.now(),
			};
			stream.push({ type: "start", partial: { ...finalMessage, content: [] } });
			for (const [index, toolCall] of turn.calls.entries()) {
				stream.push({
					type: "toolcall_start",
					contentIndex: index,
					partial: finalMessage,
				});
				stream.push({
					type: "toolcall_end",
					contentIndex: index,
					toolCall,
					partial: finalMessage,
				});
			}
			stream.push({ type: "done", reason: "toolUse", message: finalMessage });
			stream.end();
		})();

		return stream;
	};
}

describe("nano-pi-agent-core AgentTool 与多 Turn 工具循环", () => {
	it.skip("自动完成两轮工具循环：发出完整事件序列、透传 details 并输出最终汇总", async () => {
		const agent = new Agent({
			initialState: {
				systemPrompt: "你是仓库库存助手。",
				model: TEST_MODEL,
				tools: [createStockTool(lookupStock)],
			},
			streamFn: createToolScriptedStreamFn([
				{
					type: "toolCalls",
					calls: [
						{
							type: "toolCall",
							id: "call_1",
							name: "lookup_stock",
							arguments: { sku: "KB-75" },
						},
					],
				},
				{
					type: "text",
					chunks: ["KB-75 ", "当前库存为 12 件。"],
				},
			]),
		});

		const observer = observeToolAgent(agent);
		try {
			await agent.prompt("帮我查一下 KB-75 的库存。");
		} finally {
			observer.unsubscribe();
		}

		expect(observer.executions).toEqual([
			{
				toolCallId: "call_1",
				toolName: "lookup_stock",
				args: { sku: "KB-75" },
				isError: false,
				details: { sku: "KB-75", quantity: 12 },
			},
		]);
		expect(observer.replies).toEqual(["KB-75 当前库存为 12 件。"]);
		expect(agent.state.messages.map((message) => message.role)).toEqual([
			"user",
			"assistant",
			"toolResult",
			"assistant",
		]);
		const toolResult = agent.state.messages[2];
		expect(toolResult?.role).toBe("toolResult");
		if (toolResult?.role === "toolResult") {
			expect(toolResult.isError).toBe(false);
			expect(toolResult.details).toEqual({ sku: "KB-75", quantity: 12 });
		}
		// 两次 Turn 应各自产生一对 turn_start / turn_end，且整次运行只有一个 agent_start / agent_end。
		expect(observer.eventTypes.filter((t) => t === "turn_start")).toHaveLength(
			2,
		);
		expect(observer.eventTypes.filter((t) => t === "turn_end")).toHaveLength(2);
		expect(observer.eventTypes.filter((t) => t === "agent_start")).toHaveLength(
			1,
		);
		expect(observer.eventTypes.filter((t) => t === "agent_end")).toHaveLength(
			1,
		);
	});

	it.skip("工具抛异常或参数校验失败时自动转为 isError: true 的 toolResult 回传给模型", async () => {
		const agent = new Agent({
			initialState: {
				systemPrompt: "你是仓库库存助手。",
				model: TEST_MODEL,
				tools: [createStockTool(lookupStock)],
			},
			streamFn: createToolScriptedStreamFn([
				{
					type: "toolCalls",
					calls: [
						{
							type: "toolCall",
							id: "call_missing",
							name: "lookup_stock",
							arguments: { sku: "UNKNOWN-99" },
						},
						{
							type: "toolCall",
							id: "call_bad_args",
							name: "lookup_stock",
							arguments: { sku: 123 },
						},
					],
				},
				{
					type: "text",
					chunks: ["已收到错误详情，请核对商品编号。"],
				},
			]),
		});

		const observer = observeToolAgent(agent);
		try {
			await agent.prompt("查一下 UNKNOWN-99。");
		} finally {
			observer.unsubscribe();
		}

		expect(observer.executions).toHaveLength(2);
		expect(observer.executions[0]?.isError).toBe(true);
		expect(observer.executions[1]?.isError).toBe(true);
		const missingResult = agent.state.messages[2];
		const badArgsResult = agent.state.messages[3];
		expect(missingResult?.role).toBe("toolResult");
		expect(badArgsResult?.role).toBe("toolResult");
		if (
			missingResult?.role === "toolResult" &&
			badArgsResult?.role === "toolResult"
		) {
			expect(contentText(missingResult.content)).toContain("UNKNOWN-99");
			expect(contentText(badArgsResult.content)).toContain("参数校验失败");
		}
		expect(observer.replies).toEqual(["已收到错误详情，请核对商品编号。"]);
	});

	it.skip("支持 onUpdate 进度上报（结束后忽略脏更新）并在执行期维护 pendingToolCalls", async () => {
		const ProgressArgs = obj({ task: str() });
		let leakedOnUpdate:
			| ((partial: {
					content: { type: "text"; text: string }[];
					details: unknown;
			  }) => void)
			| undefined;
		const pendingDuringExec: boolean[] = [];

		const progressTool: AgentTool<typeof ProgressArgs> = {
			name: "run_task",
			label: "执行任务",
			description: "模拟带进度上报的任务。",
			parameters: ProgressArgs,
			execute: async (toolCallId, params, _signal, onUpdate) => {
				pendingDuringExec.push(agent.state.pendingToolCalls.has(toolCallId));
				leakedOnUpdate = onUpdate;
				onUpdate?.({
					content: [{ type: "text", text: `进度 50%：${params.task}` }],
					details: { percent: 50 },
				});
				return {
					content: [{ type: "text", text: `完成：${params.task}` }],
					details: { percent: 100 },
				};
			},
		};

		const agent = new Agent({
			initialState: {
				systemPrompt: "任务助手",
				model: TEST_MODEL,
				tools: [progressTool],
			},
			streamFn: createToolScriptedStreamFn([
				{
					type: "toolCalls",
					calls: [
						{
							type: "toolCall",
							id: "call_progress",
							name: "run_task",
							arguments: { task: "盘点" },
						},
					],
				},
				{ type: "text", chunks: ["盘点已完成。"] },
			]),
		});

		const updates: string[] = [];
		const observer = observeToolAgent(agent, {
			onToolUpdate: (_name, partial) => {
				updates.push(contentText(partial.content));
			},
		});
		try {
			await agent.prompt("开始盘点");
			// execute() 已经结束，此时再调用泄漏出去的 onUpdate 必须被忽略。
			leakedOnUpdate?.({
				content: [{ type: "text", text: "不应触发的脏更新" }],
				details: { percent: 999 },
			});
		} finally {
			observer.unsubscribe();
		}

		expect(pendingDuringExec).toEqual([true]);
		expect(agent.state.pendingToolCalls.size).toBe(0);
		expect(updates).toEqual(["进度 50%：盘点"]);
		expect(observer.replies).toEqual(["盘点已完成。"]);
	});
});
