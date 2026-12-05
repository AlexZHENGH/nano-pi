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
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	options: HarnessBasicsOptions = {},
): Promise<ConversationForkResult> {
	// 1. 用 createDurableModels({ live: options.live, responses: [...] }) 准备 3 条脚本化回复：
	//    第 1 条为共享首轮回复，第 2 条给根对话续聊，第 3 条给分叉分支探索替代方案
	// 2. 打开 MemoryStorage + Harness，获取 root 对话并提交第 1 轮输入，等待 settled.status === "done"
	// 3. 以 settled.answer 为分叉点调用 root.fork(settled.answer, { ownership: { kind: "ownerless" } }, ctx) 创建 branch
	// 4. 先向 root 提交第 2 轮输入并 wait()，再向 branch 提交另一条第 2 轮输入并 wait()
	// 5. 分别读取 3 条 AssistantEntry 的文本，并调用 root.entries / branch.entries 统计各自条目数后返回
	// TODO: 实现基于 root.fork() 的对话分叉与隔离验收流程
	throw new Error("请完成 runConversationForkExercise() 中的 TODO");
}
