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
	// session 级文档允许省略 scopeKey，默认归入全局 "session" 桶。
	if (def.scope === "session") {
		return scopeKey ?? "session";
	}
	// conversation / task 级文档必须绑定具体实体 ID，防止不同实例误写到同一份文档。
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
		// 从底层存储一次性加载全量快照，以快照提交号初始化会话。
		const snapshot = await storage.load(ctx);
		const session = new Session(storage, snapshot.commit);

		// 1. 重建对话元数据索引，并为每场对话预置条目数组槽位。
		for (const conversation of snapshot.conversations) {
			session.conversations.set(conversation.id, conversation);
			session.entriesByConversation.set(conversation.id, []);
		}
		// 2. 重建按条目 ID 与按对话分组的两张条目索引。
		for (const entry of snapshot.entries) {
			session.entriesById.set(entry.id, entry);
			const list = session.entriesByConversation.get(entry.conversationId) ?? [];
			list.push(entry);
			session.entriesByConversation.set(entry.conversationId, list);
		}
		// 3. 拷贝各文档桶的修订序列，供后续只读查询与历史回溯。
		for (const [key, revisions] of Object.entries(snapshot.docRevisions)) {
			session.docRevisions.set(key, [...revisions]);
		}
		// 4. 重建持久化任务表索引。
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
		// 利用 Promise 回调串起一条隐式单向链表作为无显式锁的串行队列，this.queue 是链表的尾指针（tail）：
		//
		//   Promise.resolve() ─.then(run1)─▶ tail1 ─.then(run2)─▶ tail2 ─.then(run3)─▶ tail3
		//                                                                                 ▲
		//                                                                             this.queue
		//
		// 假设并发调用 c1、c2、c3：每次 commit() 都是 O(1) 尾插（把 run 挂在当前 tail 后并推进 this.queue）；
		// 一旦前序节点 settle 并触发下一个 run，旧节点不再被引用，由 JS 引擎自动 GC 回收。
		const run = () => this.executeCommit(fn, ctx);
		// then(run, run) 表示无论前序事务成功还是抛错，只要结束就轮到本次 run 执行。
		const next = this.queue.then(run, run);
		// next.catch() 不会修改 next 本身，而是派生出一个新的已消化异常的 Promise 存回 this.queue：
		// - 对本次调用方：return next 仍会原样抛出 fn(tx) 或落盘的原始异常；
		// - 对队列下游：若 c1 抛错，this.queue 变为 fulfilled(undefined)，既不连坐后续 c2/c3，
		//   也避免队尾无人 await 时触发 Node 的 UnhandledPromiseRejection。
		this.queue = next.catch(() => undefined);
		return next;
	}

	/** 等待排队中的事务结束后关闭底层存储。 */
	async close(ctx: ChordContext = BACKGROUND_CONTEXT): Promise<void> {
		// 幂等置位关闭标记，拒绝新事务入队，再排空已在队列中的事务后释放底层存储。
		if (this.closed) return;
		this.closed = true;
		await this.queue;
		await this.storage.close(ctx);
	}

	/**
	 * 单笔事务的核心执行流程：按顺序将草稿隔离、文档差分收割、原子落盘、正式索引切换与事件广播串成一条完整链路。
	 */
	private async executeCommit<T>(fn: (tx: Transaction) => T, ctx: ChordContext): Promise<T> {
		ctx.abortSignal?.throwIfAborted();
		if (this.closed) {
			throw new Error("Session 已关闭，无法继续提交事务。");
		}

		// 1. 预分配提交号：事务内新建的所有记录都必须共享同一个 nextCommit，
		//    该值同时随 CommitBatch 传给 Storage.applyCommit() 作为顺序乐观锁（Compare-And-Swap, CAS）校验依据。
		const baseCommit = this.currentCommit;
		const nextCommit = baseCommit + 1;

		// 2. 构造影子草稿区（staged*）：浅拷贝当前正式内存索引，
		//    既让同事务内后续操作能“写后即读”，又保证回调抛错时正式状态丝毫不受污染。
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

		// 本次事务待落盘的增量集合与对外广播变更列表；touchedDocs 记录经 tx.doc() 取出、可能被原地修改的草稿。
		const createdConversations: ConversationRecord[] = [];
		const appendedEntries: EntryRecord[] = [];
		const docWrites: DocWrite[] = [];
		const mutatedTasks = new Map<TaskId, TaskRecord>();
		const changes: CommitChange[] = [];
		const touchedDocs = new Map<
			string,
			{ def: DocDefinition<JsonValue>; scopeKey: string; draft: JsonValue }
		>();

		// 事务开始前已落盘的文档修订表只读引用，供 setDoc() 始终以事务前状态为基准计算净差分。
		const committedDocRevisions = this.docRevisions;

		// 3. 装配同步事务句柄 tx：所有读操作查 staged* 草稿区，所有写操作同时更新 staged* 与增量集合。
		const tx: Transaction = {
			baseCommit,

			createConversation(options?: CreateConversationOptions): ConversationRecord {
				// 校验 ID 唯一性，构造根对话记录并同步写入草稿区与待落盘增量；返回值深拷贝隔离外部修改。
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
				// 优先按 atEntryId 解析分叉点（沿父对话可见条目反查该条目的 commit），否则回退到 atCommit / baseCommit。
				let atCommit: Commit;
				if (options?.atEntryId !== undefined) {
					const visible = resolveConversationEntries(
						stagedConversations,
						stagedEntriesByConversation,
						parentId,
						nextCommit,
					);
					const target = visible.find((entry) => entry.id === options.atEntryId);
					if (!target) {
						throw new Error(
							`无法分叉：条目 "${options.atEntryId}" 不在父对话 "${parentId}" 的历史中。`,
						);
					}
					atCommit = target.commit;
				} else {
					atCommit = options?.atCommit ?? baseCommit;
				}
				// 校验分叉提交号落在父对话生命周期内，仅写入轻量谱系指针记录（不复制父对话历史条目）。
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
				// 将分叉记录同步写入草稿区、待落盘增量与变更列表，返回深拷贝隔离外部修改。
				stagedConversations.set(id, record);
				stagedEntriesByConversation.set(id, []);
				createdConversations.push(record);
				changes.push({ kind: "conversation", conversation: structuredClone(record) });
				return structuredClone(record);
			},

			conversation(id: ConversationId): ConversationRecord | undefined {
				// 从当前草稿区读取对话元数据（可见本事务刚创建或分叉的对话），深拷贝返回。
				const record = stagedConversations.get(id);
				return record ? structuredClone(record) : undefined;
			},

			appendEntry<TData extends JsonValue>(
				def: EntryDefinition<TData>,
				conversationId: ConversationId,
				data: TData,
			): EntryRecord<TData> {
				// 校验目标对话存在后，为不可变条目打上本事务提交号 nextCommit，并同步更新两个草稿索引与增量数组。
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
				// 按 ID 读取单条记录并核对条目类型，类型不匹配时按未找到处理。
				const record = stagedEntriesById.get(id);
				if (!record || record.type !== def.type) return undefined;
				return structuredClone(record) as EntryRecord<TData>;
			},

			entries(conversationId: ConversationId, options?: ReadEntriesOptions): EntryRecord[] {
				// 沿草稿区的分叉血缘链按 asOf（默认包含本事务新写入）拼接有序条目。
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
				const storageKey = docStorageKey(def.name, key);
				// 同一事务内多次读取同一文档时复用同一份草稿引用，确保前面的原地修改对后续读取立即可见。
				const existing = touchedDocs.get(storageKey);
				if (existing) {
					return existing.draft as TValue;
				}
				// 首次读取时深拷贝当前快照作为可变草稿并登记到 touchedDocs，待事务结束时统一 diff 收割。
				const draft = structuredClone(
					resolveDocValueAsOf(stagedConversations, stagedDocRevisions, def, key, nextCommit),
				);
				touchedDocs.set(storageKey, {
					def: def as DocDefinition<JsonValue>,
					scopeKey: key,
					draft,
				});
				return draft;
			},

			docAsOf<TValue extends JsonValue>(
				def: DocDefinition<TValue>,
				commit: Commit,
				scopeKey?: string,
			): TValue {
				// 仅 rewindable 文档保留完整版本序列；沿血缘链回溯不晚于 commit 的最新修订。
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
				// 1. 以事务开始前的已落盘版本（committedDocRevisions @ baseCommit）为基准计算净差分：
				//    - 即使同一事务内多次调用 setDoc（含 latest 文档覆盖草稿数组后），基准始终保持为事务前状态；
				//    - 传入 stagedConversations 使本事务刚分叉出的对话也能按 forkCommit 继承父对话快照。
				const key = normalizeScopeKey(def, scopeKey);
				const storageKey = docStorageKey(def.name, key);
				const baseValue = resolveDocValueAsOf(
					stagedConversations,
					committedDocRevisions,
					def,
					key,
					baseCommit,
				);
				// 显式 setDoc 后移除旧草稿引用，避免事务结束收割 touchedDocs 时用旧对象覆盖本次写入。
				touchedDocs.delete(storageKey);

				const ops = diffValues(baseValue, nextValue);
				if (ops.length === 0) {
					// 2a. 净变更为空（含同事务先修改又改回原值的情况）：撤销本事务对该文档的暂存修订、落盘项与通知。
					const committedRevisions = committedDocRevisions.get(storageKey);
					if (committedRevisions) {
						stagedDocRevisions.set(storageKey, [...committedRevisions]);
					} else {
						stagedDocRevisions.delete(storageKey);
					}
					const writeIndex = docWrites.findIndex(
						(item) => item.docName === def.name && item.scopeKey === key,
					);
					if (writeIndex >= 0) {
						docWrites.splice(writeIndex, 1);
					}
					const changeIndex = changes.findIndex(
						(item) => item.kind === "doc" && item.docName === def.name && item.scopeKey === key,
					);
					if (changeIndex >= 0) {
						changes.splice(changeIndex, 1);
					}
					return { changed: false, ops: [], value: baseValue };
				}

				// 2b. 基于事务前快照应用净差分，并按官方 base/delta 模型构造本提交的唯一 DocRevision：
				//     - latest 文档或 rewindable 桶首次写入（尚无已落盘 base）：写入 kind: "base" 完整快照；
				//     - rewindable 桶已有 base 后的后续提交：只写入 kind: "delta" 纯增量补丁（官方还支持 checkpointWhen 定期打 base）。
				const nextSnapshot = applyImmutable(baseValue, ops) as TValue;
				const hasCommittedBase = (committedDocRevisions.get(storageKey) ?? []).some(
					(rev) => rev.kind === "base",
				);
				const revision: DocRevision<TValue> =
					def.history === "latest" || !hasCommittedBase
						? { commit: nextCommit, kind: "base", value: structuredClone(nextSnapshot) }
						: { commit: nextCommit, kind: "delta", ops: structuredClone(ops) };

				// 3. 把本次版本节点 revision 写入草稿版本时间线数组 list，供同事务后续读取：
				//    - 同事务第 2 次调用 setDoc 时命中首个 if（last.commit === nextCommit），直接覆盖本提交节点；
				//    - 跨 commit 时，latest 用 [revision] 覆盖使 list 长度恒为 1（只留最新 base）；
				//    - rewindable 用 list.push(revision) 追加新节点（如 [base@1, delta@2]），供 docAsOf() 从最近 base 重放。
				const list = stagedDocRevisions.get(storageKey) ?? [];
				const last = list[list.length - 1];
				if (last && last.commit === nextCommit) {
					list[list.length - 1] = revision;
				} else if (def.history === "latest") {
					stagedDocRevisions.set(storageKey, [revision]);
				} else {
					list.push(revision);
					stagedDocRevisions.set(storageKey, list);
				}

				// 4. 更新本次待落盘的 docWrites 与对外广播的 changes（同事务同文档合并为 1 条净变更）。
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

				const docChange: CommitChange = {
					kind: "doc",
					docName: def.name,
					scope: def.scope,
					scopeKey: key,
					ops: structuredClone(ops),
					value: structuredClone(nextSnapshot),
				};
				const changeIndex = changes.findIndex(
					(item) => item.kind === "doc" && item.docName === def.name && item.scopeKey === key,
				);
				if (changeIndex >= 0) {
					changes[changeIndex] = docChange;
				} else {
					changes.push(docChange);
				}

				return {
					changed: true,
					ops: structuredClone(ops),
					value: structuredClone(nextSnapshot),
				};
			},
			spawnTask<TInput, TState, TOutput>(
				def: TaskDefinition<TInput, TState, TOutput>,
				input: TInput,
				options?: SpawnTaskOptions,
			): TaskRecord<TInput, TState, TOutput> {
				// 校验任务 ID 唯一性，以 initialPhase / initialState 初始化为 runnable 状态并记入草稿区与变更集。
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
				// 从草稿区按 ID 读取任务记录（含本事务刚派生或更新的任务）。
				const record = stagedTasks.get(id);
				return record ? structuredClone(record) : undefined;
			},

			tasks(): TaskRecord[] {
				// 返回草稿区全部任务快照的深拷贝，供调度器扫描就绪或待唤醒任务。
				return [...stagedTasks.values()].map((record) => structuredClone(record));
			},

			updateTask(id: TaskId, patch: TaskRecordPatch): TaskRecord {
				const existing = stagedTasks.get(id);
				if (!existing) {
					throw new Error(`无法更新任务：任务 "${id}" 不存在。`);
				}
				// patch.wait === null 表示显式清除等待条件，undefined 表示保持原值。
				const nextWait = patch.wait === null ? undefined : (patch.wait ?? existing.wait);
				// 将增量补丁合并到既有任务记录上并刷新 updatedAtCommit，再同步写入草稿区与待落盘任务集。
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

		// 4. 同步执行业务回调；若中途抛错会直接在此中断，跳过后续收割、落盘、正式索引切换与广播，
		//    局部草稿区随栈帧丢弃实现原子回滚，且异常经 async 包装为 rejected Promise 返回给本次调用方而不影响后续排队事务。
		const result = fn(tx);

		// 收割通过 tx.doc() 原地修改的文档草稿：复用 diffValues() 对比，未改动则不产生写记录。
		for (const { def, scopeKey, draft } of touchedDocs.values()) {
			tx.setDoc(def, draft, scopeKey);
		}

		// 5. 纯读事务短路：没有任何写入时不推进提交号、不调用存储落盘，也不发布通知。
		const hasWrites =
			createdConversations.length > 0 ||
			appendedEntries.length > 0 ||
			docWrites.length > 0 ||
			mutatedTasks.size > 0;
		if (!hasWrites) {
			return result;
		}

		// 6. 打包 CommitBatch 并先原子落盘；只有 storage.applyCommit() 成功后才切换正式内存索引。
		const writtenTasks = [...mutatedTasks.values()];
		const batch: CommitBatch = {
			commit: nextCommit,
			conversations: createdConversations,
			entries: appendedEntries,
			docWrites,
			tasks: writtenTasks,
		};

		await this.storage.applyCommit(batch, ctx);

		// 将本次提交的增量回放进正式内存索引并推进 currentCommit（此时已落盘，不会与磁盘撕裂）。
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
				// history === "rewindable"：追加到递增历史序列，供 docAsOf() 回溯。
				const list = this.docRevisions.get(storageKey) ?? [];
				list.push(write.revision);
				this.docRevisions.set(storageKey, list);
			}
		}
		for (const task of writtenTasks) {
			this.tasksById.set(task.id, task);
		}
		this.currentCommit = nextCommit;

		// 7. 落盘与内存切换全部完成后，再向外部订阅者广播 CommitPublication（严格兑现“先落盘、后可见”）。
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
