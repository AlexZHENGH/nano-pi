import { BACKGROUND_CONTEXT, type Context as ChordContext } from "nano-chord/context";
import type { Session } from "../session/session.ts";
import type { Commit, ConversationId, EntryRecord } from "../types.ts";
import { reconcileTranscriptGap } from "./transcript-gap.ts";

/** 打开 `ConversationTranscript` 视图时的配置选项。 */
export type TranscriptOptions = {
	/** 初始加载与每次 `loadEarlier()` 向上翻页的条目数量，默认 4。 */
	readonly pageSize?: number;
	/** 暂停期间允许缓冲的最大新增条目数，超过则标记 `gap = true`，默认 2。 */
	readonly maxPauseBuffer?: number;
};

/**
 * 面向界面与客户端的持久化对话转录本视图。
 *
 * 完整支持三类生产能力：
 * 1. **尾部窗口 + 向上翻页**（`hasEarlier` / `loadEarlier()`）；
 * 2. **实时增量追加**（订阅 `Session` 新落盘的条目）；
 * 3. **断线重连与 `gap` 补洞**（`pause()` / `resume()` / `fillGap()`）。
 */
export class ConversationTranscript {
	private readonly session: Session;
	private readonly conversationId: ConversationId;
	private readonly pageSize: number;
	private readonly maxPauseBuffer: number;
	private items: EntryRecord[] = [];
	private loadedOffset = 0;
	private totalKnown = 0;
	private lastSeenCommit: Commit = 0;
	private paused = false;
	private pausedBuffer: EntryRecord[] = [];
	private hasGap = false;
	private unsubscribe?: () => void;

	private constructor(
		session: Session,
		conversationId: ConversationId,
		options: TranscriptOptions,
	) {
		this.session = session;
		this.conversationId = conversationId;
		this.pageSize = options.pageSize ?? 4;
		this.maxPauseBuffer = options.maxPauseBuffer ?? 2;
	}

	/** 打开指定对话的转录本视图并加载尾部最新一页。 */
	static async open(
		session: Session,
		conversationId: ConversationId,
		options: TranscriptOptions = {},
		ctx: ChordContext = BACKGROUND_CONTEXT,
	): Promise<ConversationTranscript> {
		const transcript = new ConversationTranscript(session, conversationId, options);
		await transcript.init(ctx);
		return transcript;
	}

	/** 当前已加载到视图中的有序条目列表。 */
	get entries(): readonly EntryRecord[] {
		return this.items;
	}

	/** 是否还有更早的历史条目可通过 `loadEarlier()` 加载。 */
	get hasEarlier(): boolean {
		return this.loadedOffset > 0;
	}

	/** 断线重连后是否出现未补齐的数据空洞。 */
	get gap(): boolean {
		return this.hasGap;
	}

	/** 当前视图已对齐到的最新提交号。 */
	get cursorCommit(): Commit {
		return this.lastSeenCommit;
	}

	/** 向上翻页加载更早一页历史条目并拼接到列表头部。 */
	async loadEarlier(ctx: ChordContext = BACKGROUND_CONTEXT): Promise<number> {
		if (!this.hasEarlier) return 0;
		const all = await this.session.commit((tx) => tx.entries(this.conversationId), ctx);
		const end = Math.min(this.loadedOffset, all.length);
		const start = Math.max(0, end - this.pageSize);
		const page = all.slice(start, end);
		this.loadedOffset = start;
		this.items = [...page, ...this.items];
		return page.length;
	}

	/** 模拟客户端断线：暂停实时消费，将后续到达的新条目暂存到有界缓冲区。 */
	pause(): void {
		this.paused = true;
	}

	/**
	 * 恢复连接：
	 * - 若断线期间的新增条目未超出 `maxPauseBuffer`，直接无损回放缓冲区；
	 * - 若已超出上限，清空溢出缓冲区并置 `gap = true`，提示调用方显式执行 `fillGap()`。
	 */
	resume(): void {
		if (!this.paused) return;
		this.paused = false;
		if (!this.hasGap && this.pausedBuffer.length > 0) {
			this.items = reconcileTranscriptGap(this.items, this.pausedBuffer);
			this.totalKnown += this.pausedBuffer.length;
			this.lastSeenCommit = this.session.commitNumber;
		}
		this.pausedBuffer = [];
	}

	/** 从 `Session` 拉取自上次对齐以来的缺失条目，通过 `reconcileTranscriptGap()` 补齐空洞。 */
	async fillGap(ctx: ChordContext = BACKGROUND_CONTEXT): Promise<number> {
		if (!this.hasGap) return 0;
		const authoritative = await this.session.commit((tx) => {
			const all = tx.entries(this.conversationId);
			return {
				allLength: all.length,
				missing: all.filter((entry) => entry.commit > this.lastSeenCommit),
				commit: this.session.commitNumber,
			};
		}, ctx);

		const beforeCount = this.items.length;
		this.items = reconcileTranscriptGap(this.items, authoritative.missing);
		this.totalKnown = authoritative.allLength;
		this.lastSeenCommit = authoritative.commit;
		this.hasGap = false;
		return this.items.length - beforeCount;
	}

	/** 取消底层订阅并释放视图资源。 */
	close(): void {
		this.unsubscribe?.();
		this.unsubscribe = undefined;
	}

	private async init(ctx: ChordContext): Promise<void> {
		const initial = await this.session.commit(
			(tx) => ({
				all: tx.entries(this.conversationId),
				commit: this.session.commitNumber,
			}),
			ctx,
		);
		this.totalKnown = initial.all.length;
		this.loadedOffset = Math.max(0, this.totalKnown - this.pageSize);
		this.items = initial.all.slice(this.loadedOffset);
		this.lastSeenCommit = initial.commit;

		this.unsubscribe = this.session.subscribe((pub) => {
			const added = pub.changes
				.filter(
					(change): change is Extract<typeof change, { kind: "entry" }> =>
						change.kind === "entry" && change.entry.conversationId === this.conversationId,
				)
				.map((change) => change.entry);
			if (added.length === 0) return;

			if (this.paused) {
				if (this.hasGap) return;
				if (this.pausedBuffer.length + added.length > this.maxPauseBuffer) {
					// 超出暂停缓冲上限，标记 gap 并在 resume() 后交由 fillGap() 从持久化存储补齐。
					this.hasGap = true;
					this.pausedBuffer = [];
				} else {
					this.pausedBuffer.push(...added);
				}
				return;
			}

			if (this.hasGap) return;
			this.items = [...this.items, ...added];
			this.totalKnown += added.length;
			this.lastSeenCommit = pub.commit;
		});
	}
}
