import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, type Context as ChordContext } from "nano-chord/context";
import { applyImmutable, diffValues, type JsonValue } from "nano-chord/delta";
import { docStorageKey } from "../documents.ts";
import type {
	Commit,
	CommitBatch,
	CommitChange,
	CommitListener,
	CommitPublication,
	ConversationId,
	ConversationRecord,
	CreateConversationOptions,
	DocDefinition,
	DocRevision,
	DocWrite,
	DocWriteResult,
	EntryDefinition,
	EntryId,
	EntryRecord,
	ForkConversationOptions,
	ReadEntriesOptions,
	SpawnTaskOptions,
	Storage,
	TaskDefinition,
	TaskId,
	TaskRecord,
	TaskRecordPatch,
	Transaction,
} from "../types.ts";
import { resolveConversationEntries, resolveDocValueAsOf } from "./lineage.ts";

/** 解析不同作用域文档的默认或显式 `scopeKey`。 */
function normalizeScopeKey(def: DocDefinition<JsonValue>, scopeKey?: string): string {
	if (def.scope === "session") {
		return scopeKey ?? "session";
	}
	if (!scopeKey) {
		throw new Error(`作用域为 "${def.scope}" 的文档 "${def.name}" 必须显式提供 scopeKey。`);
	}
	return scopeKey;
}

/**
 * 持久化内核的核心提交线管理器。
 *
 * 所有对对话、条目与文档的修改都必须通过 `session.commit((tx) => ...)` 串行进入：
 * - 若回调无任何写操作，不推进提交号，也不触发存储写入或外部发布；
 * - 若回调抛出异常，草稿变更全部丢弃，已落盘状态与提交号保持完好；
 * - 若存在写操作，整批变更在单一新 `commit` 号下先原子写入 `Storage`，再更新内存索引并通知订阅者。
 */
export class Session {
	private readonly storage: Storage;
	private currentCommit: Commit;
	private readonly conversations = new Map<ConversationId, ConversationRecord>();
	private readonly entriesById = new Map<EntryId, EntryRecord>();
	private readonly entriesByConversation = new Map<ConversationId, EntryRecord[]>();
	private readonly docRevisions = new Map<string, DocRevision[]>();
	private readonly tasksById = new Map<TaskId, TaskRecord>();
	private readonly listeners = new Set<CommitListener>();
	private queue: Promise<unknown> = Promise.resolve();
	private closed = false;

	private constructor(storage: Storage, initialCommit: Commit) {
		this.storage = storage;
		this.currentCommit = initialCommit;
	}

	/** 从指定 `Storage` 加载已有快照并打开 `Session`。 */
	static async open(storage: Storage, ctx: ChordContext = BACKGROUND_CONTEXT): Promise<Session> {
		ctx.abortSignal?.throwIfAborted();
		const snapshot = await storage.load(ctx);
		const session = new Session(storage, snapshot.commit);

		for (const conversation of snapshot.conversations) {
			session.conversations.set(conversation.id, conversation);
			session.entriesByConversation.set(conversation.id, []);
		}
		for (const entry of snapshot.entries) {
			session.entriesById.set(entry.id, entry);
			const list = session.entriesByConversation.get(entry.conversationId) ?? [];
			list.push(entry);
			session.entriesByConversation.set(entry.conversationId, list);
		}
		for (const [key, revisions] of Object.entries(snapshot.docRevisions)) {
			session.docRevisions.set(key, [...revisions]);
		}
		for (const task of snapshot.tasks) {
			session.tasksById.set(task.id, task);
		}

		return session;
	}

	/** 当前已原子落盘的最新提交号。 */
	get commitNumber(): Commit {
		return this.currentCommit;
	}

	/** 订阅后续每一次写提交的发布通知，返回取消订阅函数。 */
	subscribe(listener: CommitListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/**
	 * 在串行提交队列上执行一次同步事务回调。
	 *
	 * 通过 Promise 链序列化所有并发调用，保证提交号严格单调递增且不会出现写写交错。
	 */
	commit<T>(fn: (tx: Transaction) => T, ctx: ChordContext = BACKGROUND_CONTEXT): Promise<T> {
		const run = () => this.executeCommit(fn, ctx);
		const next = this.queue.then(run, run);
		// 无论本次事务成功还是失败，都不阻塞队列中后续事务的执行。
		this.queue = next.catch(() => undefined);
		return next;
	}

	/** 等待排队中的事务结束后关闭底层存储。 */
	async close(ctx: ChordContext = BACKGROUND_CONTEXT): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		await this.queue;
		await this.storage.close(ctx);
	}

	private async executeCommit<T>(fn: (tx: Transaction) => T, ctx: ChordContext): Promise<T> {
		ctx.abortSignal?.throwIfAborted();
		if (this.closed) {
			throw new Error("Session 已关闭，无法继续提交事务。");
		}

		const baseCommit = this.currentCommit;
		const nextCommit = baseCommit + 1;

		// 事务草稿区：在回调执行期间隔离未提交的写入，支持同事务内“写后即读”，出错时直接丢弃。
		const stagedConversations = new Map<ConversationId, ConversationRecord>(this.conversations);
		const stagedEntriesById = new Map<EntryId, EntryRecord>(this.entriesById);
		const stagedEntriesByConversation = new Map<ConversationId, EntryRecord[]>();
		for (const [convId, list] of this.entriesByConversation.entries()) {
			stagedEntriesByConversation.set(convId, [...list]);
		}
		const stagedDocRevisions = new Map<string, DocRevision[]>();
		for (const [key, list] of this.docRevisions.entries()) {
			stagedDocRevisions.set(key, [...list]);
		}
		const stagedTasks = new Map<TaskId, TaskRecord>(this.tasksById);

		const createdConversations: ConversationRecord[] = [];
		const appendedEntries: EntryRecord[] = [];
		const docWrites: DocWrite[] = [];
		const mutatedTasks = new Map<TaskId, TaskRecord>();
		const changes: CommitChange[] = [];

		const tx: Transaction = {
			baseCommit,

			createConversation(options?: CreateConversationOptions): ConversationRecord {
				const id = options?.id ?? `conv_${randomUUID().slice(0, 8)}`;
				if (stagedConversations.has(id)) {
					throw new Error(`对话 "${id}" 已存在。`);
				}
				const record: ConversationRecord = {
					id,
					createdAtCommit: nextCommit,
					...(options?.metadata !== undefined
						? { metadata: structuredClone(options.metadata) }
						: {}),
				};
				stagedConversations.set(id, record);
				stagedEntriesByConversation.set(id, []);
				createdConversations.push(record);
				changes.push({ kind: "conversation", conversation: structuredClone(record) });
				return structuredClone(record);
			},

			forkConversation(
				parentId: ConversationId,
				options?: ForkConversationOptions,
			): ConversationRecord {
				const parent = stagedConversations.get(parentId);
				if (!parent) {
					throw new Error(`无法分叉：父对话 "${parentId}" 不存在。`);
				}
				const atCommit = options?.atCommit ?? baseCommit;
				if (atCommit < parent.createdAtCommit || atCommit > nextCommit) {
					throw new Error(
						`分叉提交号 ${atCommit} 超出父对话 "${parentId}" 的有效范围 [${parent.createdAtCommit}, ${nextCommit}]。`,
					);
				}
				const id = options?.id ?? `conv_${randomUUID().slice(0, 8)}`;
				if (stagedConversations.has(id)) {
					throw new Error(`对话 "${id}" 已存在。`);
				}
				const record: ConversationRecord = {
					id,
					parentId,
					forkCommit: atCommit,
					createdAtCommit: nextCommit,
					...(options?.metadata !== undefined
						? { metadata: structuredClone(options.metadata) }
						: {}),
				};
				stagedConversations.set(id, record);
				stagedEntriesByConversation.set(id, []);
				createdConversations.push(record);
				changes.push({ kind: "conversation", conversation: structuredClone(record) });
				return structuredClone(record);
			},

			conversation(id: ConversationId): ConversationRecord | undefined {
				const record = stagedConversations.get(id);
				return record ? structuredClone(record) : undefined;
			},

			appendEntry<TData extends JsonValue>(
				conversationId: ConversationId,
				def: EntryDefinition<TData>,
				data: TData,
			): EntryRecord<TData> {
				if (!stagedConversations.has(conversationId)) {
					throw new Error(`无法追加条目：对话 "${conversationId}" 不存在。`);
				}
				const record: EntryRecord<TData> = {
					id: `ent_${randomUUID().slice(0, 8)}`,
					conversationId,
					type: def.type,
					data: structuredClone(data),
					commit: nextCommit,
				};
				stagedEntriesById.set(record.id, record);
				const list = stagedEntriesByConversation.get(conversationId) ?? [];
				list.push(record);
				stagedEntriesByConversation.set(conversationId, list);
				appendedEntries.push(record);
				changes.push({ kind: "entry", entry: structuredClone(record) });
				return structuredClone(record);
			},

			entry<TData extends JsonValue>(
				def: EntryDefinition<TData>,
				id: EntryId,
			): EntryRecord<TData> | undefined {
				const record = stagedEntriesById.get(id);
				if (!record || record.type !== def.type) return undefined;
				return structuredClone(record) as EntryRecord<TData>;
			},

			entries(conversationId: ConversationId, options?: ReadEntriesOptions): EntryRecord[] {
				const asOf = options?.asOf ?? nextCommit;
				return resolveConversationEntries(
					stagedConversations,
					stagedEntriesByConversation,
					conversationId,
					asOf,
				).map((entry) => structuredClone(entry));
			},

			doc<TValue extends JsonValue>(def: DocDefinition<TValue>, scopeKey?: string): TValue {
				const key = normalizeScopeKey(def, scopeKey);
				return resolveDocValueAsOf(stagedConversations, stagedDocRevisions, def, key, nextCommit);
			},

			docAsOf<TValue extends JsonValue>(
				def: DocDefinition<TValue>,
				commit: Commit,
				scopeKey?: string,
			): TValue {
				if (def.history !== "rewindable") {
					throw new Error(
						`文档 "${def.name}" 未启用 history: "rewindable"，不支持 docAsOf() 回溯。`,
					);
				}
				const key = normalizeScopeKey(def, scopeKey);
				return resolveDocValueAsOf(stagedConversations, stagedDocRevisions, def, key, commit);
			},

			setDoc<TValue extends JsonValue>(
				def: DocDefinition<TValue>,
				nextValue: TValue,
				scopeKey?: string,
			): DocWriteResult<TValue> {
				const key = normalizeScopeKey(def, scopeKey);
				const current = resolveDocValueAsOf(
					stagedConversations,
					stagedDocRevisions,
					def,
					key,
					nextCommit,
				);
				// 复用 nano-chord/delta 计算紧凑差分，并应用差分得到不可变新快照。
				const ops = diffValues(current, nextValue);
				if (ops.length === 0) {
					return { changed: false, ops: [], value: current };
				}
				const nextSnapshot = applyImmutable(current, ops) as TValue;
				const revision: DocRevision<TValue> = {
					commit: nextCommit,
					value: structuredClone(nextSnapshot),
					ops: structuredClone(ops),
				};

				const storageKey = docStorageKey(def.name, key);
				const list = stagedDocRevisions.get(storageKey) ?? [];
				// 同一事务内多次修改同一文档时，合并为本提交的最终快照。
				const last = list[list.length - 1];
				if (last && last.commit === nextCommit) {
					list[list.length - 1] = revision;
				} else if (def.history === "latest") {
					stagedDocRevisions.set(storageKey, [revision]);
				} else {
					list.push(revision);
					stagedDocRevisions.set(storageKey, list);
				}

				const writeIndex = docWrites.findIndex(
					(item) => item.docName === def.name && item.scopeKey === key,
				);
				const writeRecord: DocWrite = {
					docName: def.name,
					scope: def.scope,
					scopeKey: key,
					history: def.history,
					revision,
				};
				if (writeIndex >= 0) {
					docWrites[writeIndex] = writeRecord;
				} else {
					docWrites.push(writeRecord);
				}

				changes.push({
					kind: "doc",
					docName: def.name,
					scope: def.scope,
					scopeKey: key,
					ops: structuredClone(ops),
					value: structuredClone(nextSnapshot),
				});

				return {
					changed: true,
					ops: structuredClone(ops),
					value: structuredClone(nextSnapshot),
				};
			},

			updateDoc<TValue extends JsonValue>(
				def: DocDefinition<TValue>,
				updater: (current: TValue) => TValue,
				scopeKey?: string,
			): DocWriteResult<TValue> {
				const current = tx.doc(def, scopeKey);
				const nextValue = updater(structuredClone(current));
				return tx.setDoc(def, nextValue, scopeKey);
			},

			spawnTask<TInput, TState, TOutput>(
				def: TaskDefinition<TInput, TState, TOutput>,
				input: TInput,
				options?: SpawnTaskOptions,
			): TaskRecord<TInput, TState, TOutput> {
				const id = options?.id ?? `task_${randomUUID().slice(0, 8)}`;
				if (stagedTasks.has(id)) {
					throw new Error(`任务 "${id}" 已存在。`);
				}
				const ownership = options?.ownership ?? { kind: "root" };
				const clonedInput = structuredClone(input);
				const record: TaskRecord<TInput, TState, TOutput> = {
					id,
					kind: def.kind,
					status: "runnable",
					phase: def.initialPhase,
					input: clonedInput,
					state: structuredClone(def.initialState(clonedInput)),
					ownership: structuredClone(ownership),
					...(options?.conversationId !== undefined
						? { conversationId: options.conversationId }
						: {}),
					createdAtCommit: nextCommit,
					updatedAtCommit: nextCommit,
				};
				stagedTasks.set(id, record);
				mutatedTasks.set(id, record);
				changes.push({ kind: "task", task: structuredClone(record) });
				return structuredClone(record);
			},

			task(id: TaskId): TaskRecord | undefined {
				const record = stagedTasks.get(id);
				return record ? structuredClone(record) : undefined;
			},

			tasks(): TaskRecord[] {
				return [...stagedTasks.values()].map((record) => structuredClone(record));
			},

			updateTask(id: TaskId, patch: TaskRecordPatch): TaskRecord {
				const existing = stagedTasks.get(id);
				if (!existing) {
					throw new Error(`无法更新任务：任务 "${id}" 不存在。`);
				}
				const nextWait = patch.wait === null ? undefined : (patch.wait ?? existing.wait);
				const updated: TaskRecord = {
					id: existing.id,
					kind: existing.kind,
					status: patch.status ?? existing.status,
					phase: patch.phase ?? existing.phase,
					input: existing.input,
					state: patch.state !== undefined ? structuredClone(patch.state) : existing.state,
					...(patch.output !== undefined
						? { output: structuredClone(patch.output) }
						: existing.output !== undefined
							? { output: existing.output }
							: {}),
					...(patch.error !== undefined
						? { error: patch.error }
						: existing.error !== undefined
							? { error: existing.error }
							: {}),
					...(nextWait !== undefined ? { wait: structuredClone(nextWait) } : {}),
					ownership: existing.ownership,
					...(existing.conversationId !== undefined
						? { conversationId: existing.conversationId }
						: {}),
					createdAtCommit: existing.createdAtCommit,
					updatedAtCommit: nextCommit,
				};
				stagedTasks.set(id, updated);
				mutatedTasks.set(id, updated);
				changes.push({ kind: "task", task: structuredClone(updated) });
				return structuredClone(updated);
			},
		};

		const result = fn(tx);

		// 纯读事务不推进提交号，不触发存储落盘，也不发布事件。
		const hasWrites =
			createdConversations.length > 0 ||
			appendedEntries.length > 0 ||
			docWrites.length > 0 ||
			mutatedTasks.size > 0;
		if (!hasWrites) {
			return result;
		}

		const writtenTasks = [...mutatedTasks.values()];
		const batch: CommitBatch = {
			commit: nextCommit,
			conversations: createdConversations,
			entries: appendedEntries,
			docWrites,
			tasks: writtenTasks,
		};

		// 先原子写入存储，成功后才把草稿区切换为正式内存状态并通知订阅者。
		await this.storage.applyCommit(batch, ctx);

		for (const conversation of createdConversations) {
			this.conversations.set(conversation.id, conversation);
			this.entriesByConversation.set(conversation.id, []);
		}
		for (const entry of appendedEntries) {
			this.entriesById.set(entry.id, entry);
			const list = this.entriesByConversation.get(entry.conversationId) ?? [];
			list.push(entry);
			this.entriesByConversation.set(entry.conversationId, list);
		}
		for (const write of docWrites) {
			const storageKey = docStorageKey(write.docName, write.scopeKey);
			if (write.history === "latest") {
				this.docRevisions.set(storageKey, [write.revision]);
			} else {
				const list = this.docRevisions.get(storageKey) ?? [];
				list.push(write.revision);
				this.docRevisions.set(storageKey, list);
			}
		}
		for (const task of writtenTasks) {
			this.tasksById.set(task.id, task);
		}
		this.currentCommit = nextCommit;

		const publication: CommitPublication = {
			commit: nextCommit,
			changes,
		};
		for (const listener of this.listeners) {
			listener(publication);
		}

		return result;
	}
}
