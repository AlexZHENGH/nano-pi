import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
	fauxToolCall,
	type RegisterFauxProviderOptions,
} from "@earendil-works/pi-ai/providers/faux";
import {
	AssistantEntry,
	createRegistry,
	defineDoc,
	defineExtension,
	defineTool,
	type EntryRecord,
	type Extension,
	Harness,
	hook,
	type LiveState,
	MemoryStorage,
	section,
	ToolResultEntry,
	ToolTask,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import {
	createDurableModels,
	extractAssistantText,
	extractLiveGenerationText,
	extractLiveGenerationThinking,
} from "../shared/models.ts";

/** 对话级自定义文档：持久化保存当前旅行准备清单。 */
export type TodoState = {
	items: string[];
};

/**
 * 声明对话级自定义文档 `app.todo`：
 * - `history: "rewindable"` 与 `fork: "asOf"` 让分叉对话自动继承分叉时刻的清单快照。
 * - 每累计 20 条增量 Delta 写一次完整基线检查点，控制重放开销。
 */
export const TodoDoc = defineDoc<TodoState>({
	kind: "app.todo",
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ items: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 20,
});

/** 工具：向当前对话的 `TodoDoc` 原子追加一项待办。 */
export const addTodoTool = defineTool({
	name: "add_todo",
	description: "向当前对话的旅行准备清单追加一项待办。",
	parameters: obj({ item: str() }),
	execute: async (args, api, ctx) => {
		const count = await api.commit(async (tx) => {
			const doc = await tx.doc(TodoDoc, api.conversationId);
			if (!doc.items.includes(args.item)) {
				doc.items.push(args.item);
			}
			return doc.items.length;
		}, ctx);
		api.output(`已加入清单：${args.item}（当前共 ${count} 项）`);
		return {};
	},
});

/** 工具：清空当前对话的 `TodoDoc`。 */
export const clearTodosTool = defineTool({
	name: "clear_todos",
	description: "清空当前对话的旅行准备清单。",
	parameters: obj({}),
	execute: async (_args, api, ctx) => {
		const removed = await api.commit(async (tx) => {
			const doc = await tx.doc(TodoDoc, api.conversationId);
			const prev = doc.items.length;
			doc.items.splice(0, doc.items.length);
			return prev;
		}, ctx);
		api.output(`已清空旅行准备清单（移除 ${removed} 项）`);
		return {};
	},
});

/** 业务扩展：打包 `todo-list` 动态提示词段落与两个清单工具。 */
export const todoExtension = defineExtension({
	name: "todo",
	sections: [
		section("todo-list", async ({ read, conversationId }, ctx) => {
			const doc = await read.snapshot(TodoDoc, conversationId, ctx);
			const items = doc?.items ?? [];
			return items.length === 0
				? "当前旅行准备清单为空。"
				: `当前旅行准备清单：${items.join("、")}`;
		}),
	],
	tools: [addTodoTool, clearTodosTool],
});

/**
 * 练习：返回一个名为 `"todo-guard"` 的扩展，使用 `hook(ToolTask, { beforeTool })`
 * 拦截对 `clear_todos` 工具的调用并返回 `{ block: "清空旅行准备清单属于高危操作，已被守卫拦截。" }`；
 * 对其他工具返回 `undefined` 放行。
 */
export function createClearGuardExtension(): Extension {
	return defineExtension({
		name: "todo-guard",
		hooks: [
			hook(ToolTask, {
				beforeTool: (call) => {
					if (call.name === "clear_todos") {
						return {
							block: "清空旅行准备清单属于高危操作，已被守卫拦截。",
						};
					}
					return undefined;
				},
			}),
		],
	});
}

/** 14.3 主流程默认提示词。 */
export const GUARDED_TODO_PROMPT =
	"请先把“带护照”和“查潮汐”加入旅行准备清单，再尝试清空整个清单，最后告诉我清单里现在还剩什么。";

/** 单条已落盘工具结果的摘要。 */
export type ToolResultSummary = {
	readonly toolName: string;
	readonly isError: boolean;
	readonly text: string;
	readonly diagnosticCodes: readonly string[];
};

/** 运行受守卫保护的待办会话时的可选参数。 */
export type GuardedTodoOptions = {
	readonly live?: boolean;
	/** 是否安装 `createClearGuardExtension()` 守卫，默认 `true`。 */
	readonly withGuard?: boolean;
	readonly fauxOptions?: RegisterFauxProviderOptions;
	readonly onThinkingDelta?: (delta: string) => void;
	readonly onTextDelta?: (delta: string) => void;
};

/** `runGuardedTodoSession` 的返回摘要。 */
export type GuardedTodoResult = {
	readonly mode: "faux" | "live";
	readonly toolResults: readonly ToolResultSummary[];
	readonly clearToolResult: ToolResultSummary | undefined;
	readonly todos: readonly string[];
	readonly finalAnswer: string;
};

/** 从 `pi.tool-result` 条目提取结构化摘要。 */
function summarizeToolResult(
	entry: EntryRecord,
): ToolResultSummary | undefined {
	if (!ToolResultEntry.is(entry)) return undefined;
	const msg = entry.model?.[0];
	if (!msg || msg.role !== "toolResult") return undefined;
	const text = msg.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text",
		)
		.map((block) => block.text)
		.join("");
	const diagnosticCodes = (entry.data?.diagnostics ?? [])
		.map((d) => d.code)
		.filter((code): code is string => typeof code === "string");
	return {
		toolName: msg.toolName,
		isError: msg.isError,
		text,
		diagnosticCodes,
	};
}

/**
 * 统一主流程：安装 `todoExtension`（以及默认的 `createClearGuardExtension()` 守卫），
 * 让模型依次调用 `add_todo` 原子写入 `TodoDoc`、尝试调用高危 `clear_todos`，
 * 并由 `section("todo-list")` 在每轮请求前自动注入当前清单。
 */
export async function runGuardedTodoSession(
	options: GuardedTodoOptions = {},
): Promise<GuardedTodoResult> {
	const ctx = BACKGROUND_CONTEXT;
	const withGuard = options.withGuard ?? true;
	const { models, modelRef, mode } = createDurableModels({
		live: options.live,
		fauxOptions: options.fauxOptions ?? {
			tokensPerSecond: 35,
			tokenSize: { min: 2, max: 4 },
		},
		responses: [
			fauxAssistantMessage(
				[
					fauxThinking(
						"先调用 add_todo 把“带护照”和“查潮汐”写入旅行准备清单。",
					),
					fauxToolCall("add_todo", { item: "带护照" }, { id: "call-1" }),
					fauxToolCall("add_todo", { item: "查潮汐" }, { id: "call-2" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[fauxToolCall("clear_todos", {}, { id: "call-3" })],
				{
					stopReason: "toolUse",
				},
			),
			fauxAssistantMessage([
				fauxText(
					withGuard
						? "清空清单的操作已被安全守卫拦截，“带护照”和“查潮汐”仍安全保存在清单中。"
						: "清单已被清空，目前没有任何待办项。",
				),
			]),
		],
	});

	const storage = new MemoryStorage();
	const registry = createRegistry();
	registry.install(todoExtension);
	if (withGuard) {
		registry.install(createClearGuardExtension());
	}

	const harness = await Harness.open(
		storage,
		{
			models,
			registry,
			settings: { progress: { partialIntervalMs: 15 } },
		},
		ctx,
	);

	try {
		const root = await harness.root(ctx, { agent: { model: modelRef } });

		// 挂载 watch 实时消费思考与正文增量
		const watch = await root.watch(ctx);
		let emittedThinking = 0;
		let emittedText = 0;
		watch.start(async (call) => {
			if (call.kind !== "value") return;
			const liveDoc = call.value.docs["pi.live"] as LiveState | undefined;
			const thinking = extractLiveGenerationThinking(liveDoc);
			if (thinking.length > emittedThinking) {
				options.onThinkingDelta?.(thinking.slice(emittedThinking));
				emittedThinking = thinking.length;
			}
			const text = extractLiveGenerationText(liveDoc);
			if (text.length > emittedText) {
				options.onTextDelta?.(text.slice(emittedText));
				emittedText = text.length;
			}
		});

		const submission = await root.submit(
			{ type: "input", content: GUARDED_TODO_PROMPT },
			ctx,
		);
		const settled = await submission.wait(ctx);
		if (settled.status !== "done" || settled.type !== "input") {
			throw new Error(`提交未正常回答，状态：${settled.status}`);
		}

		await harness.waitForIdle(ctx);
		await watch.stop();

		// 读取落盘的助手回答、全部工具结果以及 TodoDoc 自定义文档快照
		const assistantEntry = await root.commit(
			(tx) => tx.entry(AssistantEntry, settled.answer),
			ctx,
		);
		const finalAnswer = extractAssistantText(assistantEntry);
		if (finalAnswer.length > emittedText) {
			options.onTextDelta?.(finalAnswer.slice(emittedText));
		}

		const page = await root.entries({ order: "ascending" }, 50, undefined, ctx);
		const toolResults = page.items
			.map((entry) => summarizeToolResult(entry))
			.filter((item): item is ToolResultSummary => item !== undefined);
		const clearToolResult = toolResults.find(
			(item) => item.toolName === "clear_todos",
		);
		const todoSnapshot = await harness.snapshot(TodoDoc, root.id, ctx);

		return {
			mode,
			toolResults,
			clearToolResult,
			todos: todoSnapshot?.items ?? [],
			finalAnswer,
		};
	} finally {
		await harness.close(ctx);
	}
}
