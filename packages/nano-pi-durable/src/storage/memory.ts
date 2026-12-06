import type { Context as ChordContext } from "nano-chord/context";
import { docStorageKey } from "../documents.ts";
import type {
	Commit,
	CommitBatch,
	ConversationRecord,
	DocRevision,
	EntryRecord,
	Storage,
	StorageSnapshot,
	TaskId,
	TaskRecord,
} from "../types.ts";

/**
 * 纯内存持久化存储后端。
 *
 * 所有写入都通过 `structuredClone()` 与调用方隔离，避免外部意外修改内部状态；
 * 常用于本地单元测试与无需落盘的临时会话。
 */
export class MemoryStorage implements Storage {
	private currentCommit: Commit = 0;
	private readonly conversations: ConversationRecord[] = [];
	private readonly entries: EntryRecord[] = [];
	private readonly docRevisions = new Map<string, DocRevision[]>();
	private readonly tasks = new Map<TaskId, TaskRecord>();

	async load(ctx: ChordContext): Promise<StorageSnapshot> {
		ctx.abortSignal?.throwIfAborted();
		// 将 Map 结构的文档修订表转换为纯对象快照并深拷贝，与外部引用完全隔离。
		const docRecord: Record<string, readonly DocRevision[]> = {};
		for (const [key, revisions] of this.docRevisions.entries()) {
			docRecord[key] = structuredClone(revisions);
		}
		return {
			commit: this.currentCommit,
			conversations: structuredClone(this.conversations),
			entries: structuredClone(this.entries),
			docRevisions: docRecord,
			tasks: structuredClone([...this.tasks.values()]),
		};
	}

	async applyCommit(batch: CommitBatch, ctx: ChordContext): Promise<void> {
		ctx.abortSignal?.throwIfAborted();
		// 顺序乐观锁（Compare-And-Swap, CAS）守卫：`batch.commit` 由 Session 在事务内提前定号，这里强制校验连续递增，
		// 防止并发乱序、重复重放或多写者误连导致提交线跳号或覆盖。
		if (batch.commit !== this.currentCommit + 1) {
			throw new Error(`提交号不连续：期望 ${this.currentCommit + 1}，实际收到 ${batch.commit}。`);
		}

		// 1. 追加本提交新建的对话元数据与不可变条目。
		for (const conversation of batch.conversations) {
			this.conversations.push(structuredClone(conversation));
		}
		for (const entry of batch.entries) {
			this.entries.push(structuredClone(entry));
		}

		// 2. 按文档历史策略写入修订记录：latest 仅保留最新快照，rewindable 追加递增序列。
		for (const write of batch.docWrites) {
			const key = docStorageKey(write.docName, write.scopeKey);
			const revision = structuredClone(write.revision);
			if (write.history === "latest") {
				this.docRevisions.set(key, [revision]);
			} else {
				// history === "rewindable"：追加到递增历史序列，供 docAsOf() 回溯。
				const list = this.docRevisions.get(key) ?? [];
				list.push(revision);
				this.docRevisions.set(key, list);
			}
		}

		for (const task of batch.tasks) {
			this.tasks.set(task.id, structuredClone(task));
		}

		this.currentCommit = batch.commit;
	}

	async close(_ctx: ChordContext): Promise<void> {
		// 内存后端无外部句柄需要释放。
	}
}
