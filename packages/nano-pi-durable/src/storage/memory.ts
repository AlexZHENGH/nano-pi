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
		// 严格校验提交号连续递增，防止乱序写入破坏单调提交线不变量。
		if (batch.commit !== this.currentCommit + 1) {
			throw new Error(`提交号不连续：期望 ${this.currentCommit + 1}，实际收到 ${batch.commit}。`);
		}

		for (const conversation of batch.conversations) {
			this.conversations.push(structuredClone(conversation));
		}
		for (const entry of batch.entries) {
			this.entries.push(structuredClone(entry));
		}
		for (const write of batch.docWrites) {
			const key = docStorageKey(write.docName, write.scopeKey);
			const revision = structuredClone(write.revision);
			if (write.history === "latest") {
				// 仅保留最新版本的文档直接覆盖数组，控制内存占用。
				this.docRevisions.set(key, [revision]);
			} else {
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
