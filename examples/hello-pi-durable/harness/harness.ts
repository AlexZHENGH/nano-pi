import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
	AssistantEntry,
	createRegistry,
	Harness,
	MemoryStorage,
} from "@earendil-works/pi-durable";
import { createDurableModels, extractAssistantText } from "../shared/models.ts";

/** 运行基础示范或练习时的可选参数。 */
export type HarnessBasicsOptions = {
	/** 为 true 时改用真实 OpenAI 兼容模型；默认 false 走离线确定性回复。 */
	readonly live?: boolean;
};

/** `runHarnessBasicsDemo` 返回的观测摘要。 */
export type HarnessBasicsResult = {
	readonly mode: "faux" | "live";
	/** 两轮对话的提问与回答记录。 */
	readonly turns: readonly {
		readonly prompt: string;
		readonly answer: string;
	}[];
	/** 两轮提交按顺序收到的助手文本回复。 */
	readonly answers: readonly string[];
	/** `root.watch()` 期间收到的增量值帧次数（不含初始快照）。 */
	readonly watchFrameCount: number;
	/** 两轮结束后对话转录本中的总条目数。 */
	readonly entryCount: number;
	/** 对话文档快照中出现的内置文档键名列表（如 `pi.agent`、`pi.live`、`pi.usage`）。 */
	readonly docKinds: readonly string[];
};

/**
 * 示范：打开 `Harness`，获取根对话，订阅 `watch()` 增量流，连续提交两轮输入并读取持久化回答。
 */
export async function runHarnessBasicsDemo(
	options: HarnessBasicsOptions = {},
): Promise<HarnessBasicsResult> {
	const ctx = BACKGROUND_CONTEXT;
	const { models, modelRef, mode } = createDurableModels({
		live: options.live,
		responses: [
			fauxAssistantMessage(
				"上海秋天最值得逛的是外滩万国建筑群与武康路梧桐大道。",
			),
			fauxAssistantMessage(
				"漫步途中可以尝一尝刚出锅的生煎包或热腾腾的小笼包。",
			),
		],
	});

	// 打开绑定 MemoryStorage 的 Harness，并初始化根对话绑定的默认模型
	const storage = new MemoryStorage();
	const registry = createRegistry();
	const harness = await Harness.open(storage, { models, registry }, ctx);

	try {
		const root = await harness.root(ctx, { agent: { model: modelRef } });

		// 在提交前挂载 watch()，实时计数每一帧增量更新
		const watch = await root.watch(ctx);
		let watchFrameCount = 0;
		let latestEntryCount = watch.value.entries.length;
		let latestDocKinds = Object.keys(watch.value.docs).sort();

		watch.start(async (call) => {
			if (call.kind !== "value") return;
			watchFrameCount += 1;
			latestEntryCount = call.value.entries.length;
			latestDocKinds = Object.keys(call.value.docs).sort();
		});

		const prompts = [
			"用一句话介绍上海秋天最值得逛的地方。",
			"顺着刚才的话题，再用一句话推荐一种当地小吃。",
		];
		const turns: { readonly prompt: string; readonly answer: string }[] = [];
		const answers: string[] = [];

		// 逐轮提交输入并等待持久化结算，再通过事务读取对应 AssistantEntry
		for (const content of prompts) {
			const submission = await root.submit({ type: "input", content }, ctx);
			const settled = await submission.wait(ctx);
			if (settled.status !== "done" || settled.type !== "input") {
				throw new Error(`提交未正常回答，当前状态：${settled.status}`);
			}
			const assistantEntry = await root.commit(
				(tx) => tx.entry(AssistantEntry, settled.answer),
				ctx,
			);
			const answer = extractAssistantText(assistantEntry);
			turns.push({ prompt: content, answer });
			answers.push(answer);
		}

		// 等待 watch 消费完收尾提交后再停止监听
		await harness.waitForIdle(ctx);
		await watch.stop();

		// 从存储侧查询完整转录本，核对条目数
		const page = await root.entries({ order: "ascending" }, 50, undefined, ctx);

		return {
			mode,
			turns,
			answers,
			watchFrameCount,
			entryCount: Math.max(latestEntryCount, page.items.length),
			docKinds: latestDocKinds,
		};
	} finally {
		await harness.close(ctx);
	}
}

/** 练习 `runConversationForkExercise` 的验收结果结构。 */
export type ConversationForkResult = {
	/** 根对话与分叉共享的第 1 轮回答。 */
	readonly sharedFirstAnswer: string;
	/** 根对话在分叉点之后独立推进的第 2 轮回答。 */
	readonly rootSecondAnswer: string;
	/** 分叉对话在分叉点之后独立推进的第 2 轮回答。 */
	readonly branchSecondAnswer: string;
	/** 根对话完整历史中的条目总数（第 1 轮 2 条 + 根分支第 2 轮 2 条 = 4）。 */
	readonly rootEntryCount: number;
	/** 分叉对话完整历史中的条目总数（共享前缀 2 条 + 分叉第 2 轮 2 条 = 4）。 */
	readonly branchEntryCount: number;
	/** 根对话与分叉对话是否拥有不同的 conversationId。 */
	readonly distinctIds: boolean;
};

/**
 * 练习：在完成第 1 轮对话后从回答条目处调用 `root.fork()` 分叉出独立分支，
 * 分别在根对话与分叉上推进不同的第 2 轮输入，验证“共享前缀、后续隔离”。
 */
export async function runConversationForkExercise(
	options: HarnessBasicsOptions = {},
): Promise<ConversationForkResult> {
	const ctx = BACKGROUND_CONTEXT;

	// 1. 准备 3 条脚本化回复：第 1 条为共享首轮，第 2 条给根对话，第 3 条给分叉分支
	const { models, modelRef } = createDurableModels({
		live: options.live,
		responses: [
			fauxAssistantMessage(
				"出发前最重要的是查好潮汐与天气，并带上防晒和防风外套。",
			),
			fauxAssistantMessage(
				"雨天可以改去海边美术馆看展，顺便在临海咖啡馆听雨休息。",
			),
			fauxAssistantMessage(
				"晴朗无风时最值得傍晚沿着海岸线骑行，顺便看一场海上日落。",
			),
		],
	});

	// 2. 打开 Harness，获取 root 对话并完成第 1 轮共享提交
	const storage = new MemoryStorage();
	const registry = createRegistry();
	const harness = await Harness.open(storage, { models, registry }, ctx);

	try {
		const root = await harness.root(ctx, { agent: { model: modelRef } });

		const firstSub = await root.submit(
			{
				type: "input",
				content: "周末去海边短途旅行，用一句话说出发前最重要的一项准备。",
			},
			ctx,
		);
		const firstSettled = await firstSub.wait(ctx);
		if (firstSettled.status !== "done" || firstSettled.type !== "input") {
			throw new Error(`首轮提交未正常回答，状态：${firstSettled.status}`);
		}

		// 3. 以首轮回答条目为分叉点创建独立分支，继承前缀历史与 pi.agent 配置
		const branch = await root.fork(
			firstSettled.answer,
			{ ownership: { kind: "ownerless" } },
			ctx,
		);

		// 4. 分别向 root 与 branch 提交不同的第 2 轮输入并等待各自结算
		const rootSecondSub = await root.submit(
			{
				type: "input",
				content: "如果当天预报有雨，用一句话给一个室内备选安排。",
			},
			ctx,
		);
		const rootSecondSettled = await rootSecondSub.wait(ctx);
		if (
			rootSecondSettled.status !== "done" ||
			rootSecondSettled.type !== "input"
		) {
			throw new Error(
				`根对话第 2 轮未正常回答，状态：${rootSecondSettled.status}`,
			);
		}

		const branchSecondSub = await branch.submit(
			{
				type: "input",
				content: "如果当天晴朗无风，用一句话给一个最值得安排的户外活动。",
			},
			ctx,
		);
		const branchSecondSettled = await branchSecondSub.wait(ctx);
		if (
			branchSecondSettled.status !== "done" ||
			branchSecondSettled.type !== "input"
		) {
			throw new Error(
				`分叉对话第 2 轮未正常回答，状态：${branchSecondSettled.status}`,
			);
		}

		// 5. 读取 3 条 AssistantEntry 文本并查询两条对话各自的完整历史条目数
		const [sharedEntry, rootSecondEntry, branchSecondEntry] = await Promise.all(
			[
				root.commit((tx) => tx.entry(AssistantEntry, firstSettled.answer), ctx),
				root.commit(
					(tx) => tx.entry(AssistantEntry, rootSecondSettled.answer),
					ctx,
				),
				branch.commit(
					(tx) => tx.entry(AssistantEntry, branchSecondSettled.answer),
					ctx,
				),
			],
		);

		const [rootPage, branchPage] = await Promise.all([
			root.entries({ order: "ascending" }, 50, undefined, ctx),
			branch.entries({ order: "ascending" }, 50, undefined, ctx),
		]);

		return {
			sharedFirstAnswer: extractAssistantText(sharedEntry),
			rootSecondAnswer: extractAssistantText(rootSecondEntry),
			branchSecondAnswer: extractAssistantText(branchSecondEntry),
			rootEntryCount: rootPage.items.length,
			branchEntryCount: branchPage.items.length,
			distinctIds: root.id !== branch.id,
		};
	} finally {
		await harness.close(ctx);
	}
}
