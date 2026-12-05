import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	type FauxResponseStep,
	fauxAssistantMessage,
} from "@earendil-works/pi-ai/providers/faux";
import {
	AssistantEntry,
	ConversationBusy,
	createRegistry,
	Harness,
	MemoryStorage,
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
	const ctx = BACKGROUND_CONTEXT;

	// 1. 准备可控闸门：第 1 轮响应在 release() 前一直挂起，确保对话保持忙碌态
	let releaseFirst!: () => void;
	const firstHeld = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	const slowFirst: FauxResponseStep = async () => {
		await firstHeld;
		return fauxAssistantMessage("可以先考虑自驾或高铁前往青岛。");
	};

	const { models, modelRef } = createDurableModels({
		responses: [
			slowFirst,
			fauxAssistantMessage(
				"已按你的引导改用高铁方案：建议乘坐高铁直达青岛站，省去堵车烦恼。",
			),
		],
	});

	// 2. 打开 MemoryStorage + Harness，提交第 1 轮输入让对话进入忙碌态
	const harness = await Harness.open(
		new MemoryStorage(),
		{
			models,
			registry: createRegistry(),
			settings: { followUpMode: "all" },
		},
		ctx,
	);

	try {
		const root = await harness.root(ctx, { agent: { model: modelRef } });
		const firstSub = await root.submit(
			{ type: "input", content: "帮我规划周末去青岛的交通方式。" },
			ctx,
		);

		// 3. 忙碌期间测试 whenBusy: "reject" 必须抛出 ConversationBusy
		let rejectedBusy = false;
		try {
			await root.submit(
				{
					type: "input",
					content: "仅在空闲时才允许提交。",
					whenBusy: "reject",
				},
				ctx,
			);
		} catch (error) {
			rejectedBusy = error instanceof ConversationBusy;
		}

		// 4. 提交 whenBusy: "steer" 引导消息，以及一条待撤回的排队输入
		const steerSub = await root.submit(
			{
				type: "input",
				content: "请优先考虑高铁，不要推荐自驾。",
				whenBusy: "steer",
			},
			ctx,
		);
		const withdrawnSub = await root.submit(
			{ type: "input", content: "顺便查下机票（稍后撤回）。" },
			ctx,
		);
		const withdrawStatus = await withdrawnSub.abort(ctx);

		// 5. 放行第 1 轮回答，等待首轮与 steer 轮均结算完成
		releaseFirst();
		const firstSettled = await firstSub.wait(ctx);
		const steerSettled = await steerSub.wait(ctx);
		await withdrawnSub.wait(ctx);

		if (firstSettled.status !== "done" || steerSettled.status !== "done") {
			throw new Error(
				`提交未正常结算：first=${firstSettled.status}, steer=${steerSettled.status}`,
			);
		}
		if (steerSettled.type !== "input") {
			throw new Error("steerSettled 类型异常");
		}
		const steerEntry = await root.commit(
			(tx) => tx.entry(AssistantEntry, steerSettled.answer),
			ctx,
		);

		// 6. 执行非破坏性 reset()：切出新活跃上下文，同时保留全部原始转录本历史
		await root.reset("新阶段交接：去程已定高铁，接下来只规划返程安排。", ctx);
		const activeContext = await root.context(ctx);
		const fullHistory = await root.entries(
			{ order: "ascending" },
			50,
			undefined,
			ctx,
		);

		return {
			rejectedBusy,
			withdrawStatus,
			steerAnswer: extractAssistantText(steerEntry),
			resetHeadKind: activeContext.head?.kind,
			activeEntryCount: activeContext.entries.length,
			totalHistoryEntries: fullHistory.items.length,
		};
	} finally {
		await harness.close(ctx);
	}
}
