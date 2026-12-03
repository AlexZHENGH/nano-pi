import type { StreamFn } from "nano-pi-agent-core";
import {
	type AssistantMessage,
	type Context,
	createAssistantMessageEventStream,
	type Model,
	type StopReason,
	type ToolCall,
} from "nano-pi-ai";

/** 创建离线测试用的虚拟模型定义。 */
export function createTestModel(id = "nano-test-model"): Model {
	return {
		id,
		name: id,
		provider: "test",
		api: "openai-completions",
		baseUrl: "http://localhost:0",
		contextWindow: 32768,
		maxTokens: 1024,
	};
}

/** 构造一条离线测试用的 `AssistantMessage`（支持纯文本或工具调用）。 */
export function makeAssistantMessage(
	content: Array<{ type: "text"; text: string } | ToolCall>,
	stopReason: StopReason = "stop",
): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "test",
		model: "nano-test-model",
		stopReason,
		timestamp: Date.now(),
	};
}

/**
 * 创建离线脚本化 `StreamFn`：按顺序回放预设的 `AssistantMessage`，同时记录每次收到的 `Context`。
 */
export function createScriptedStream(responses: AssistantMessage[]): {
	streamFn: StreamFn;
	recordedContexts: Context[];
} {
	const queue = [...responses];
	const recordedContexts: Context[] = [];

	const streamFn: StreamFn = (_model, context) => {
		recordedContexts.push(context);
		const next = queue.shift();
		if (!next) {
			throw new Error("脚本化 streamFn 响应已耗尽");
		}
		const stream = createAssistantMessageEventStream();
		queueMicrotask(() => {
			stream.push({ type: "start", partial: next });
			for (const [index, block] of next.content.entries()) {
				if (block.type === "text") {
					stream.push({
						type: "text_start",
						contentIndex: index,
						partial: next,
					});
					stream.push({
						type: "text_delta",
						contentIndex: index,
						delta: block.text,
						partial: next,
					});
					stream.push({
						type: "text_end",
						contentIndex: index,
						content: block.text,
						partial: next,
					});
				} else if (block.type === "toolCall") {
					stream.push({
						type: "toolcall_start",
						contentIndex: index,
						partial: next,
					});
					stream.push({
						type: "toolcall_end",
						contentIndex: index,
						toolCall: block,
						partial: next,
					});
				}
			}
			stream.push({
				type: "done",
				reason: next.stopReason === "toolUse" ? "toolUse" : "stop",
				message: next,
			});
			stream.end();
		});
		return stream;
	};

	return { streamFn, recordedContexts };
}
