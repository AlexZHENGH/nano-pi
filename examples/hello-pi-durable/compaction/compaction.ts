import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
	AssistantMessage,
	Message,
	TranscriptContext,
} from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import {
	CompactionEntry,
	type CompactionReason,
	CompactionTask,
	type Conversation,
	createRegistry,
	defineExtension,
	type Extension,
	Harness,
	hook,
	LiveDoc,
	MemoryStorage,
} from "@earendil-works/pi-durable";
import { createDurableModels } from "../shared/models.ts";

/** 单轮对话压缩观测快照。 */
export type CompactionTurnSnapshot = {
	readonly label: string;
	readonly contextMessages: number;
	readonly storedEntries: number;
	readonly headReason?: CompactionReason;
	readonly summaryPreview?: string;
};

/** 后台自动压缩与忙碌期手动压缩的演示结果。 */
export type CompactionDemoResult = {
	readonly mode: "faux" | "live";
	readonly turns: readonly CompactionTurnSnapshot[];
	readonly backgroundCompacted: boolean;
	readonly manualStatusBeforeAnswer: string;
	readonly manualStatusAfterAnswer: string;
	readonly finalContextMessages: number;
	readonly finalStoredEntries: number;
};

/** 上下文溢出自动恢复演示结果。 */
export type OverflowRecoveryResult = {
	readonly answerStatus: string;
	readonly headReason?: CompactionReason;
	readonly contextMessages: number;
	readonly storedEntries: number;
	readonly summaryCount: number;
};

/** 从模型消息中提取可读的纯文本片段。 */
function extractMessageText(message: Message | undefined): string {
	if (message === undefined || message.role === "system") return "";
	if (typeof message.content === "string") return message.content;
	const textBlock = message.content.find((block) => block.type === "text");
	return textBlock?.type === "text" ? textBlock.text.replaceAll("\n", " ") : "";
}

/** 采集对话当前的模型上下文视角与底层持久化条目总数。 */
async function snapshotConversation(
	conversation: Conversation,
	label: string,
): Promise<CompactionTurnSnapshot> {
	const context = BACKGROUND_CONTEXT;
	const view = await conversation.context(context);
	const stored = (await conversation.entries({}, 1000, undefined, context))
		.items.length;
	const headReason = CompactionEntry.is(view.head)
		? view.head.data.reason
		: undefined;
	const firstUserOrSummary = view.messages.find((msg) => msg.role === "user");
	const summaryPreview =
		headReason !== undefined
			? extractMessageText(firstUserOrSummary).slice(0, 90)
			: undefined;

	return {
		label,
		contextMessages: view.messages.length,
		storedEntries: stored,
		...(headReason !== undefined ? { headReason } : {}),
		...(summaryPreview !== undefined ? { summaryPreview } : {}),
	};
}

/**
 * 演示官方 `@earendil-works/pi-durable` 的后台阈值压缩与忙碌期手动 `compact()`：
 *
 * 1. 配置 3000 token 的小窗口模型与 `backgroundTokens` 阈值，多轮对话跨过阈值后在后台异步总结，
 *    前台对话不被阻塞，且底层 `entries()` 完整保留原始记录；
 * 2. 对话正在生成回答时调用 `root.compact("...")`，摘要先在后台完成并进入收件箱，
 *    等当前回答落盘后在 turn boundary 自动落盘生效。
 */
export async function runCompactionDemo(
	options: { readonly live?: boolean } = {},
): Promise<CompactionDemoResult> {
	const context = BACKGROUND_CONTEXT;

	// 真实模型模式：通过 `createDurableModels({ live: true })` 跑通两轮短对话 + 手动 compact()。
	if (options.live) {
		const { models, modelRef } = createDurableModels({ live: true });
		const harness = await Harness.open(
			new MemoryStorage(),
			{ models, registry: createRegistry() },
			context,
		);
		try {
			const root = await harness.root(context, {
				agent: {
					model: modelRef,
					instructions: "请用简短中文回复，每次不超过两句话。",
				},
			});
			const turns: CompactionTurnSnapshot[] = [];
			for (const question of [
				"我想周末去厦门玩，推荐一个住处区域。",
				"再推荐两道当地必吃小吃。",
			]) {
				const sub = await root.submit(
					{ type: "input", content: question },
					context,
				);
				await sub.wait(context);
				turns.push(await snapshotConversation(root, `提问“${question}”后`));
			}

			const manualTaskId = await root.compact(
				"保留推荐的住宿区域与小吃清单",
				context,
			);
			const { state } = await harness.waitForTask(manualTaskId, context);
			const placementId =
				state.outcome.status === "completed"
					? state.outcome.result.submissionId
					: undefined;
			const placement = placementId
				? await harness.submission(placementId, context)
				: undefined;
			const manualStatusAfterAnswer = placement
				? (await placement.wait(context)).status
				: "skipped";
			const afterManual = await snapshotConversation(root, "手动 compact() 后");
			turns.push(afterManual);

			return {
				mode: "live",
				turns,
				backgroundCompacted: false,
				manualStatusBeforeAnswer: "idle",
				manualStatusAfterAnswer,
				finalContextMessages: afterManual.contextMessages,
				finalStoredEntries: afterManual.storedEntries,
			};
		} finally {
			await harness.close(context);
		}
	}

	// 离线模式：构造 3000 token 小窗口模型，可确定性观察后台阈值压缩与忙碌期手动压缩。
	let summaries = 0;
	let hold: Promise<void> | undefined;
	async function respond(
		transcript: TranscriptContext,
	): Promise<AssistantMessage> {
		const first = transcript.messages[0];
		if (
			first?.role === "system" &&
			typeof first.content === "string" &&
			first.content.includes("summarization")
		) {
			summaries += 1;
			return fauxAssistantMessage(
				`## 目标\n厦门周末两日游规划（后台/手动摘要 #${summaries}）。`,
			);
		}
		const held = hold;
		hold = undefined;
		await held;
		const question = transcript.messages.findLast(
			(message) => message.role === "user",
		);
		return fauxAssistantMessage(
			`关于“${extractMessageText(question)}”的详细建议：${"行程细节、交通换乘与避坑提示 ".repeat(160)}`,
		);
	}

	const faux = fauxProvider({
		models: [{ id: "tiny-3k", contextWindow: 3000, maxTokens: 1000 }],
	});
	faux.setResponses(Array.from({ length: 60 }, () => respond));
	const models = createModels();
	models.setProvider(faux.provider);

	// 当上下文超过 `contextWindow - reserveTokens - backgroundTokens = 1200` 时后台启动压缩；
	// 超过 `contextWindow - reserveTokens = 2000` 时阻塞等待压缩完成。
	const settings = {
		compaction: {
			enabled: true,
			reserveTokens: 1000,
			keepRecentTokens: 400,
			backgroundTokens: 800,
		},
	};

	const harness = await Harness.open(
		new MemoryStorage(),
		{ models, registry: createRegistry(), settings },
		context,
	);

	try {
		const root = await harness.root(context, {
			agent: { model: { provider: "faux", modelId: "tiny-3k" } },
		});

		const turns: CompactionTurnSnapshot[] = [];
		const questions = [
			"住在哪里最方便？",
			"有什么必吃的海鲜和小吃？",
			"鼓浪屿怎么安排半日游？",
			"沙坡尾值得去吗？",
		];

		for (const question of questions) {
			const sub = await root.submit(
				{ type: "input", content: question },
				context,
			);
			await sub.wait(context);
			// 等待本轮触发的后台压缩任务收尾，便于在快照中直接观察压缩结果。
			const running =
				(await harness.snapshot(LiveDoc, root.id, context))?.compactions ?? [];
			for (const { taskId } of running) {
				await harness.waitForTask(taskId, context);
			}
			turns.push(await snapshotConversation(root, `提问“${question}”后`));
		}

		const backgroundCompacted = turns.some(
			(item) => item.headReason === "threshold",
		);

		// 演示忙碌期手动压缩：先挂起下一轮回答，同时发起 `root.compact()`。
		let releaseAnswer!: () => void;
		hold = new Promise<void>((resolve) => {
			releaseAnswer = resolve;
		});
		const busySubmission = await root.submit(
			{ type: "input", content: "市区交通怎么安排？" },
			context,
		);
		const manualTaskId = await root.compact("保留住宿与美食清单", context);
		const { state } = await harness.waitForTask(manualTaskId, context);
		const placementId =
			state.outcome.status === "completed"
				? state.outcome.result.submissionId
				: undefined;
		if (placementId === undefined) {
			throw new Error(
				"预期手动 compact() 产生落盘提交，但未返回 submissionId。",
			);
		}
		const placement = await harness.submission(placementId, context);
		if (!placement) {
			throw new Error("未找到手动压缩对应的提交句柄。");
		}

		// 此时前台回答尚未结束，压缩摘要先停留在收件箱（queued）等待 turn boundary。
		const manualStatusBeforeAnswer = (await placement.status(context)).status;

		// 放行前台回答，回答落盘后压缩摘要自动生效。
		releaseAnswer();
		await busySubmission.wait(context);
		const manualStatusAfterAnswer = (await placement.wait(context)).status;
		const afterManual = await snapshotConversation(
			root,
			"忙碌期手动 compact() 落盘后",
		);
		turns.push(afterManual);

		return {
			mode: "faux",
			turns,
			backgroundCompacted,
			manualStatusBeforeAnswer,
			manualStatusAfterAnswer,
			finalContextMessages: afterManual.contextMessages,
			finalStoredEntries: afterManual.storedEntries,
		};
	} finally {
		await harness.close(context);
	}
}

/**
 * 练习 1：模拟供应商返回上下文溢出（`"prompt is too long"`），验证 Harness 自动压缩并重试一次。
 *
 * 提示：
 * 1. 关闭后台压缩（`backgroundTokens: 0`），避免在溢出前就被后台提前压缩；
 * 2. 先进行一轮正常提问积累历史，再把 `overflowOnce` 置为 `true` 提交第二轮问题；
 * 3. 在 Faux 响应函数里，当 `overflowOnce` 为 `true` 时重置标志并返回
 *    `fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long" })`；
 * 4. 观察第二轮提交最终结算为 `"done"`，且 `view.head` 是 `reason: "overflow"` 的 `CompactionEntry`。
 */
export async function runOverflowRecoveryDemo(): Promise<OverflowRecoveryResult> {
	const context = BACKGROUND_CONTEXT;
	let overflowOnce = false;
	let summaryCount = 0;

	// 构造会在收到第二次提问时模拟上下文溢出的离线响应函数，并处理摘要请求。
	async function respond(
		transcript: TranscriptContext,
	): Promise<AssistantMessage> {
		const first = transcript.messages[0];
		if (
			first?.role === "system" &&
			typeof first.content === "string" &&
			first.content.includes("summarization")
		) {
			summaryCount += 1;
			return fauxAssistantMessage(
				`## 溢出压缩摘要\n保留前置旅行偏好与已定事项（摘要 #${summaryCount}）。`,
			);
		}
		if (overflowOnce) {
			overflowOnce = false;
			return fauxAssistantMessage("", {
				stopReason: "error",
				errorMessage: "prompt is too long",
			});
		}
		const question = transcript.messages.findLast(
			(message) => message.role === "user",
		);
		return fauxAssistantMessage(
			`针对“${extractMessageText(question)}”的回复：${"详细行程建议 ".repeat(120)}`,
		);
	}

	const faux = fauxProvider({
		models: [{ id: "tiny-overflow", contextWindow: 3000, maxTokens: 1000 }],
	});
	faux.setResponses(Array.from({ length: 20 }, () => respond));
	const models = createModels();
	models.setProvider(faux.provider);

	// 关闭后台压缩（backgroundTokens: 0），确保下面的压缩纯粹由上下文溢出触发。
	const harness = await Harness.open(
		new MemoryStorage(),
		{
			models,
			registry: createRegistry(),
			settings: {
				compaction: {
					enabled: true,
					reserveTokens: 500,
					keepRecentTokens: 100,
					backgroundTokens: 0,
				},
			},
		},
		context,
	);

	try {
		const root = await harness.root(context, {
			agent: { model: { provider: "faux", modelId: "tiny-overflow" } },
		});

		// 先积累一轮历史对话，使压缩有可摘要的早期内容。
		const first = await root.submit(
			{ type: "input", content: "先帮我列出厦门必去景点" },
			context,
		);
		await first.wait(context);

		// 开启一次上下文溢出错误，验证 Harness 自动压缩并重试一次完成回答。
		overflowOnce = true;
		const second = await root.submit(
			{ type: "input", content: "帮我整理一份打包清单" },
			context,
		);
		const settled = await second.wait(context);
		const view = await root.context(context);
		const stored = (await root.entries({}, 1000, undefined, context)).items
			.length;
		const headReason = CompactionEntry.is(view.head)
			? view.head.data.reason
			: undefined;

		return {
			answerStatus: settled.status,
			...(headReason !== undefined ? { headReason } : {}),
			contextMessages: view.messages.length,
			storedEntries: stored,
			summaryCount,
		};
	} finally {
		await harness.close(context);
	}
}

/**
 * 练习 2：编写一个带 `beforeCompact` 钩子的扩展，拦截压缩任务并注入自定义摘要。
 *
 * 提示：
 * 1. 使用 `defineExtension({ name: "custom-compaction", hooks: [hook(CompactionTask, { beforeCompact: ... })] })`；
 * 2. 在 `beforeCompact` 回调中返回 `{ kind: "summary", summary: customSummary }` 接管模型总结（不消耗模型请求）。
 */
export function createCustomCompactionExtension(
	customSummary: string,
): Extension {
	// 使用 `defineExtension` 与 `hook(CompactionTask, { beforeCompact })` 返回接管摘要生成的扩展。
	return defineExtension({
		name: "custom-compaction",
		hooks: [
			hook(CompactionTask, {
				beforeCompact: () => ({ kind: "summary", summary: customSummary }),
			}),
		],
	});
}

// 导出内部依赖以确保练习者在补全 TODO 时可直接复用这些符号。
export { CompactionTask, defineExtension, hook };
