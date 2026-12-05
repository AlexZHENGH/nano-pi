import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	type FauxResponseStep,
	fauxAssistantMessage,
} from "@earendil-works/pi-ai/providers/faux";
import {
	AssistantEntry,
	createRegistry,
	Harness,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createDurableModels, extractAssistantText } from "../shared/models.ts";

/** 运行 SQLite 持久化与恢复示范的可选参数。 */
export type SqliteRecoveryOptions = {
	/** 为 true 时连接 `.env` 真实模型；默认 false 使用离线受控模型演示中途关闭续跑。 */
	readonly live?: boolean;
	/** SQLite 文件路径（CLI 默认写入 `output/session.sqlite`，测试传入临时目录）。 */
	readonly dbPath: string;
};

/** `runSqliteRecoveryDemo` 返回的持久化恢复观测摘要。 */
export type SqliteRecoveryResult = {
	readonly mode: "faux" | "live";
	readonly dbPath: string;
	/** 第一次关闭后、以 `readOnly: true` 检查时磁盘上仍挂起的任务数（离线中断模式下 >= 1）。 */
	readonly pendingTasksBeforeResume: number;
	/** 第一次关闭后、以 `readOnly: true` 检查时磁盘上未结算的提交数（离线中断模式下 >= 1）。 */
	readonly pendingSubmissionsBeforeResume: number;
	/** 重启后用相同 `requestId` 重复提交是否返回同一个 `SubmissionId`（幂等去重）。 */
	readonly deduplicatedSameId: boolean;
	/** 重启续跑后最终落盘的回答文本。 */
	readonly resumedAnswer: string;
	/** 重启收尾后磁盘上的总条目数。 */
	readonly totalEntries: number;
};

/** 删除可能残留的 SQLite 主文件与 WAL/SHM 旁路文件。 */
async function resetSqliteFiles(dbPath: string): Promise<void> {
	await mkdir(dirname(dbPath), { recursive: true });
	await Promise.all([
		rm(dbPath, { force: true }),
		rm(`${dbPath}-wal`, { force: true }),
		rm(`${dbPath}-shm`, { force: true }),
	]);
}

/**
 * 示范：用 `openNodeSqliteStorage()` 将对话与任务持久化到磁盘 SQLite 文件，
 * 依次验证：关闭中断 -> `readOnly: true` 旁路检查 -> 重开同一文件 -> `requestId` 幂等去重 -> `resume()` 续跑。
 */
export async function runSqliteRecoveryDemo(
	options: SqliteRecoveryOptions,
): Promise<SqliteRecoveryResult> {
	const ctx = BACKGROUND_CONTEXT;
	const { dbPath } = options;
	await resetSqliteFiles(dbPath);

	const registry = createRegistry();
	const requestId = "weekend-trip-1";
	const firstPrompt = "用一句话推荐一个适合周末两日游的海滨城市。";

	if (options.live) {
		// 真实模型模式：完成第 1 轮落盘 -> 关闭 -> 只读校验 -> 重开并验证 requestId 幂等与第 2 轮衔接
		const { models, modelRef } = createDurableModels({ live: true });

		const firstHarness = await Harness.open(
			await openNodeSqliteStorage(dbPath),
			{ models, registry },
			ctx,
		);
		const root1 = await firstHarness.root(ctx, { agent: { model: modelRef } });
		const sub1 = await root1.submit(
			{ type: "input", content: firstPrompt, requestId },
			ctx,
		);
		const settled1 = await sub1.wait(ctx);
		if (settled1.status !== "done") {
			throw new Error(`第 1 轮提交未完成，状态：${settled1.status}`);
		}
		await firstHarness.close(ctx);

		const reader = await Harness.open(
			await openNodeSqliteStorage(dbPath),
			{ models, registry, readOnly: true },
			ctx,
		);
		const inspection = await reader.inspect(ctx);
		await reader.close(ctx);

		const secondHarness = await Harness.open(
			await openNodeSqliteStorage(dbPath),
			{ models, registry },
			ctx,
		);
		try {
			const root2 = await secondHarness.root(ctx);
			const duplicateSub = await root2.submit(
				{ type: "input", content: firstPrompt, requestId },
				ctx,
			);
			const deduplicatedSameId = duplicateSub.id === sub1.id;

			const sub2 = await root2.submit(
				{
					type: "input",
					content: "顺着你刚才推荐的城市，用一句话推荐一道当地特色小吃。",
				},
				ctx,
			);
			const settled2 = await sub2.wait(ctx);
			if (settled2.status !== "done" || settled2.type !== "input") {
				throw new Error(`第 2 轮提交未完成，状态：${settled2.status}`);
			}
			const answer2 = await root2.commit(
				(tx) => tx.entry(AssistantEntry, settled2.answer),
				ctx,
			);
			const page = await root2.entries(
				{ order: "ascending" },
				50,
				undefined,
				ctx,
			);

			return {
				mode: "live",
				dbPath,
				pendingTasksBeforeResume: inspection.tasks.length,
				pendingSubmissionsBeforeResume: inspection.submissions.length,
				deduplicatedSameId,
				resumedAnswer: extractAssistantText(answer2),
				totalEntries: page.items.length,
			};
		} finally {
			await secondHarness.close(ctx);
		}
	}

	// 离线默认模式：在模型请求进行中关闭 Harness，精确复现“中途退出 -> 磁盘留痕 -> 重开续跑”
	let requestStarted!: () => void;
	const requestEntered = new Promise<void>((resolve) => {
		requestStarted = resolve;
	});
	const stalledStep: FauxResponseStep = async (_context, streamOptions) => {
		requestStarted();
		// 等待关闭触发 AbortSignal，模拟请求尚未返回时进程退出
		await new Promise<void>((resolve) => {
			if (streamOptions?.signal?.aborted) {
				resolve();
				return;
			}
			streamOptions?.signal?.addEventListener("abort", () => resolve(), {
				once: true,
			});
		});
		return fauxAssistantMessage("（被中断的请求）");
	};

	const firstModels = createDurableModels({
		responses: [stalledStep],
	});

	// 1. 首次打开 SQLite，提交带 requestId 的输入，在请求尚未完成时关闭 Harness
	const firstHarness = await Harness.open(
		await openNodeSqliteStorage(dbPath),
		{ models: firstModels.models, registry },
		ctx,
	);
	const root1 = await firstHarness.root(ctx, {
		agent: { model: firstModels.modelRef },
	});
	const firstSub = await root1.submit(
		{ type: "input", content: firstPrompt, requestId },
		ctx,
	);
	await requestEntered;
	await firstHarness.close(ctx);

	// 2. 以 readOnly: true 打开同一 SQLite 文件，只做旁路检查而不触发任何调度或写入
	const reader = await Harness.open(
		await openNodeSqliteStorage(dbPath),
		{ models: firstModels.models, registry, readOnly: true },
		ctx,
	);
	const inspection = await reader.inspect(ctx);
	await reader.close(ctx);

	// 3. 重新打开同一 SQLite 文件，验证 requestId 幂等去重并调用 resume() 续跑未完成任务
	const secondModels = createDurableModels({
		responses: [
			fauxAssistantMessage(
				"青岛很适合周末两日游：第一天逛八大关和栈桥，第二天去小麦岛吹海风看日落。",
			),
		],
	});
	const secondHarness = await Harness.open(
		await openNodeSqliteStorage(dbPath),
		{ models: secondModels.models, registry },
		ctx,
	);
	try {
		const root2 = await secondHarness.root(ctx);
		// 用相同 requestId 重复提交，必须找回原 Submission 而不是重复写入第二条 pi.user
		const reacquired = await root2.submit(
			{ type: "input", content: firstPrompt, requestId },
			ctx,
		);
		const deduplicatedSameId = reacquired.id === firstSub.id;

		secondHarness.resume();
		const settled = await reacquired.wait(ctx);
		if (settled.status !== "done" || settled.type !== "input") {
			throw new Error(`重启续跑后提交未完成，状态：${settled.status}`);
		}

		const assistantEntry = await root2.commit(
			(tx) => tx.entry(AssistantEntry, settled.answer),
			ctx,
		);
		const page = await root2.entries(
			{ order: "ascending" },
			50,
			undefined,
			ctx,
		);

		return {
			mode: "faux",
			dbPath,
			pendingTasksBeforeResume: inspection.tasks.length,
			pendingSubmissionsBeforeResume: inspection.submissions.length,
			deduplicatedSameId,
			resumedAnswer: extractAssistantText(assistantEntry),
			totalEntries: page.items.length,
		};
	} finally {
		await secondHarness.close(ctx);
	}
}

/** 练习 `runBusyControlExercise` 的验收结果。 */
export type BusyControlResult = {
	/** 忙碌时提交 `whenBusy: "reject"` 是否准确抛出 `ConversationBusy`。 */
	readonly rejectedBusy: boolean;
	/** 对排队中的提交调用 `abort()` 是否返回 `"aborted"`。 */
	readonly withdrawStatus: "aborted" | "already_placed" | "settled";
	/** `whenBusy: "steer"` 引导消息在下一轮得到的最终回答。 */
	readonly steerAnswer: string;
	/** 调用 `root.reset(handoff)` 后，`root.context()` 的 `head` 条目类型应为 `"pi.reset"`。 */
	readonly resetHeadKind: string | undefined;
	/** 重置后进入模型活跃上下文的条目数（仅包含 `pi.reset` 本身，即 `1`）。 */
	readonly activeEntryCount: number;
	/** 原始不可变转录本中保留的总条目数（旧历史未被删除，共 5 条：2 轮 4 条 + 1 条 `pi.reset`）。 */
	readonly totalHistoryEntries: number;
};

/**
 * 练习：在对话处于忙碌状态时验证三项控制能力，最后执行非破坏性上下文重置：
 * 1. `whenBusy: "reject"` 抛出 `ConversationBusy`；
 * 2. `whenBusy: "steer"` 排队引导 + 对另一条排队输入调用 `abort()` 撤回；
 * 3. `root.reset(handoff)` 写入 `pi.reset` 切出新上下文，同时完整保留历史转录本。
 */
export async function runBusyControlExercise(): Promise<BusyControlResult> {
	// 提示步骤：
	// 1. 构造一个带手动 release 闸门的 FauxResponseStep 作为第 1 轮回复，第 2 轮回复给出高铁交通方案
	// 2. 用 MemoryStorage 打开 Harness（可配置 settings: { followUpMode: "all" }），向 root 提交第 1 轮输入使其进入忙碌态
	// 3. 忙碌期间依次：
	//    - 提交 whenBusy: "reject" 并捕获 ConversationBusy
	//    - 提交 whenBusy: "steer"（如“请优先考虑高铁，不要推荐自驾。”）
	//    - 提交一条普通排队输入并立刻调用 withdrawnSub.abort(ctx) 撤回
	// 4. 放行第 1 轮闸门，等待 firstSub 与 steerSub 均 settle 为 done，读出 steerSub 的回答文本
	// 5. 调用 root.reset("新阶段交接：去程已定高铁，接下来只规划返程安排。", ctx)
	// 6. 分别调用 root.context(ctx) 与 root.entries({ order: "ascending" }, 50, undefined, ctx) 收集结果并返回
	// TODO: 实现忙碌对话控制（reject / steer / abort）与非破坏性 reset() 练习
	throw new Error("请完成 runBusyControlExercise() 中的 TODO");
}
