import type { Context as ChordContext } from "nano-chord/context";
import type { JsonValue, Op } from "nano-chord/delta";

/**
 * 单调递增的持久化提交编号。
 *
 * 初始状态为 `0`；每次产生至少一条写操作的事务成功落盘后递增 `1`。
 * 条目、对话分叉点与文档版本都锚定在同一条提交线上，从而保证跨实体的时间一致性。
 */
export type Commit = number;

/** 对话的唯一标识。 */
export type ConversationId = string;

/** 对话条目的唯一标识。 */
export type EntryId = string;

/**
 * 持久化对话的元数据记录。
 *
 * 当对话由 `forkConversation()` 从父对话分叉而来时，同时记录 `parentId` 与 `forkCommit`，
 * 读取子对话历史时会沿血缘链截取父对话在 `forkCommit`（含）之前的条目与文档快照。
 */
export type ConversationRecord = {
	readonly id: ConversationId;
	readonly parentId?: ConversationId;
	readonly forkCommit?: Commit;
	readonly createdAtCommit: Commit;
	readonly metadata?: JsonValue;
};

/**
 * 类型化的对话条目定义，通过 `defineEntry()` 创建。
 *
 * 与官方 `@earendil-works/pi-durable` 的差异：官方同时支持附带 Schema 校验器与索引投影；
 * 这里保留最核心的 `type` 标识与泛型载荷类型 `TData`，便于在读写时获得完整的 TypeScript 推导。
 */
export type EntryDefinition<TData extends JsonValue = JsonValue> = {
	readonly type: string;
	/** 类型守卫：按 `entry.type` 收窄 `EntryRecord` 的 `data` 类型。 */
	readonly is: (entry: EntryRecord | undefined) => entry is EntryRecord<TData>;
	/** 仅用于编译期承载泛型参数 `TData` 的幽灵标记，运行时恒为 `undefined`。 */
	readonly __data?: TData;
};

/**
 * 写入存储的单条不可变对话条目。
 *
 * 条目一旦落盘永不原地修改，只通过追加新条目或从历史提交点分叉来演进对话。
 */
export type EntryRecord<TData extends JsonValue = JsonValue> = {
	readonly id: EntryId;
	readonly conversationId: ConversationId;
	readonly type: string;
	readonly data: TData;
	readonly commit: Commit;
};

/**
 * 文档的归属作用域。
 *
 * - `"session"`：整个会话共享一份实例（默认 `scopeKey` 为 `"session"`）；
 * - `"conversation"`：每个对话各自独立一份实例，`scopeKey` 为对话 ID，支持分叉继承；
 * - `"task"`：每个持久化任务独立一份实例，`scopeKey` 为任务 ID。
 */
export type DocScope = "session" | "conversation" | "task";

/**
 * 文档历史保留策略。
 *
 * - `"latest"`：只关心最新版本，不支持 `docAsOf()` 历史回溯；
 * - `"rewindable"`：按提交号保留完整版本序列与差分操作，支持按任意 `commit` 回溯快照。
 */
export type DocHistoryMode = "latest" | "rewindable";

/**
 * `conversation` 作用域文档在对话分叉时的继承策略。
 *
 * - `"empty"`：子对话从 `initial()` 重新开始；
 * - `"asOf"`：子对话在自己尚未写入前，按 `forkCommit` 继承父对话在该提交点的文档快照。
 */
export type DocForkMode = "empty" | "asOf";

/**
 * 类型化的持久化文档定义，通过 `defineDoc()` 创建。
 *
 * 与官方 `@earendil-works/pi-durable` 的差异：官方还支持 `transient` 瞬态文档与只读视图；
 * 这里保留 `scope`、`history`、`fork` 与 `initial()` 四个核心维度，并在更新时直接复用
 * `nano-chord/delta` 的 `diffValues()` / `applyImmutable()` 计算紧凑差分。
 */
export type DocDefinition<TValue extends JsonValue = JsonValue> = {
	readonly name: string;
	readonly scope: DocScope;
	readonly history: DocHistoryMode;
	readonly fork: DocForkMode;
	readonly initial: () => TValue;
};

/**
 * 单个文档在某次提交时留下的版本记录（对齐官方 `pi-durable` 的 `base` / `delta` 双形态）。
 *
 * - `kind: "base"`：完整快照（用于 `history: "latest"`，以及 `rewindable` 文档桶的首次写入 / 检查点）；
 * - `kind: "delta"`：纯 `nano-chord/delta` 增量补丁（用于 `rewindable` 文档已有 `base` 后的后续提交，回溯时从最近一个 `base` 顺序重放）。
 */
export type DocRevision<TValue extends JsonValue = JsonValue> =
	| {
			readonly commit: Commit;
			readonly kind: "base";
			readonly value: TValue;
	  }
	| {
			readonly commit: Commit;
			readonly kind: "delta";
			readonly ops: readonly Op[];
	  };

/**
 * 单次文档写入操作在提交批次中的表示。
 */
export type DocWrite = {
	readonly docName: string;
	readonly scope: DocScope;
	readonly scopeKey: string;
	readonly history: DocHistoryMode;
	readonly revision: DocRevision;
};

/**
 * `tx.setDoc()` 与 `tx.updateDoc()` 的返回结果。
 *
 * 当新旧值深相等时 `changed` 为 `false`、`ops` 为空数组，不会产生多余的写记录。
 */
export type DocWriteResult<TValue extends JsonValue> = {
	readonly changed: boolean;
	readonly ops: readonly Op[];
	readonly value: TValue;
};

/**
 * 单次提交对外部订阅者公开的变更明细（辨别联合）。
 */
export type CommitChange =
	| {
			readonly kind: "conversation";
			readonly conversation: ConversationRecord;
	  }
	| {
			readonly kind: "entry";
			readonly entry: EntryRecord;
	  }
	| {
			readonly kind: "doc";
			readonly docName: string;
			readonly scope: DocScope;
			readonly scopeKey: string;
			readonly ops: readonly Op[];
			readonly value: JsonValue;
	  };

/**
 * 一次写提交落盘后向订阅者发布的完整通知。
 */
export type CommitPublication = {
	readonly commit: Commit;
	readonly changes: readonly CommitChange[];
};

/**
 * 传递给 `Storage.applyCommit()` 的原子落盘批次。
 */
export type CommitBatch = {
	readonly commit: Commit;
	readonly conversations: readonly ConversationRecord[];
	readonly entries: readonly EntryRecord[];
	readonly docWrites: readonly DocWrite[];
};

/**
 * `Storage.load()` 加载出的全量会话快照。
 *
 * `docRevisions` 按 `${docName}\0${scopeKey}` 键组织版本数组，每组按 `commit` 严格递增排列。
 */
export type StorageSnapshot = {
	readonly commit: Commit;
	readonly conversations: readonly ConversationRecord[];
	readonly entries: readonly EntryRecord[];
	readonly docRevisions: Readonly<Record<string, readonly DocRevision[]>>;
};

/**
 * 持久化存储后端抽象。
 *
 * 无论底层是 `MemoryStorage` 还是后续章节的 `openNodeSqliteStorage`，
 * 只需实现 `load`、`applyCommit`、`close` 三个原语即可接入 `Session` 提交线。
 */
export type Storage = {
	/** 启动 `Session.open()` 时一次性加载全量持久化快照，用于重建内存索引。 */
	load(ctx: ChordContext): Promise<StorageSnapshot>;
	/**
	 * 原子落盘一笔提交批次（要么全部生效，要么全部回滚）。
	 *
	 * 契约：`batch.commit` 由 `Session` 在事务开始时提前算好（以便批次内各记录共享同一提交号），
	 * 实现方必须校验 `batch.commit === currentCommit + 1`，作为顺序乐观锁（Compare-And-Swap, CAS）防止乱序写入、重复重放或多写者冲突。
	 */
	applyCommit(batch: CommitBatch, ctx: ChordContext): Promise<void>;
	/** 释放底层连接或文件句柄（幂等）。 */
	close(ctx: ChordContext): Promise<void>;
};

/** 创建根对话时的可选参数。 */
export type CreateConversationOptions = {
	readonly id?: ConversationId;
	readonly metadata?: JsonValue;
};

/** 从父对话分叉子对话时的可选参数。 */
export type ForkConversationOptions = {
	readonly id?: ConversationId;
	/** 指定从父对话的哪一条可见条目处分叉（对齐官方 `pi-durable` 按条目分叉的语义，底层取该条目的 `commit`）。 */
	readonly atEntryId?: EntryId;
	/** 指定要从父对话的哪一次提交分叉（未传 `atEntryId` 时生效，默认使用当前最新提交号）。 */
	readonly atCommit?: Commit;
	readonly metadata?: JsonValue;
};

/** 查询对话条目列表时的可选参数。 */
export type ReadEntriesOptions = {
	/** 指定截止提交号（含），用于查看历史时间点的对话内容。 */
	readonly asOf?: Commit;
};

/**
 * 传入 `session.commit((tx) => ...)` 的同步事务句柄。
 *
 * 与官方差异：官方 `Transaction` 方法为 `async`（支持按需异步读盘并配套 `ReadAfterWrite` 校验）；
 * 教学版在 `Session.open()` 时加载全量内存索引，因此事务回调保持纯同步，天然杜绝在事务内执行外部异步 I/O。
 * 只有当回调正常返回且存在写操作时，所有变更才会在同一个新 `commit` 号下原子落盘。
 */
export type Transaction = {
	/** 当前事务开始时已落盘的最新提交号。 */
	readonly baseCommit: Commit;
	/** 创建一个新的根对话。 */
	createConversation(options?: CreateConversationOptions): ConversationRecord;
	/** 从已有父对话在指定条目（`atEntryId`）或提交点（`atCommit`）分叉出一条新对话。 */
	forkConversation(parentId: ConversationId, options?: ForkConversationOptions): ConversationRecord;
	/** 按 ID 读取对话元数据。 */
	conversation(id: ConversationId): ConversationRecord | undefined;
	/** 向指定对话追加一条类型化条目（与官方一致：`def` 在前，`conversationId` 在后）。 */
	appendEntry<TData extends JsonValue>(
		def: EntryDefinition<TData>,
		conversationId: ConversationId,
		data: TData,
	): EntryRecord<TData>;
	/** 按 ID 与条目定义读取单条条目；类型不匹配或不存在时返回 `undefined`。 */
	entry<TData extends JsonValue>(
		def: EntryDefinition<TData>,
		id: EntryId,
	): EntryRecord<TData> | undefined;
	/** 沿分叉血缘链读取对话的完整有序条目列表。 */
	entries(conversationId: ConversationId, options?: ReadEntriesOptions): EntryRecord[];
	/**
	 * 读取文档当前值的可变草稿（`conversation` 作用域支持 `fork: "asOf"` 继承）。
	 *
	 * 可直接原地修改返回对象（如 `plan.stops.push("外滩")`），事务提交时自动通过 `nano-chord/delta` 的 `diffValues()` 计算差分并落盘；
	 * 与官方差异：官方使用 Proxy 实时追踪草稿变更，教学版简化为提交时统一对比，外部用法完全一致。
	 */
	doc<TValue extends JsonValue>(def: DocDefinition<TValue>, scopeKey?: string): TValue;
	/** 读取 `rewindable` 文档在指定历史提交点 `commit` 的值（支持跨越分叉边界回溯）。 */
	docAsOf<TValue extends JsonValue>(
		def: DocDefinition<TValue>,
		commit: Commit,
		scopeKey?: string,
	): TValue;
	/** 用新值整体覆盖文档（适用于替换顶层原始值或整体快照），内部通过 `nano-chord/delta` 计算差分并生成不可变新快照。 */
	setDoc<TValue extends JsonValue>(
		def: DocDefinition<TValue>,
		nextValue: TValue,
		scopeKey?: string,
	): DocWriteResult<TValue>;
};

/** 订阅每次写提交落盘通知的监听器函数。 */
export type CommitListener = (publication: CommitPublication) => void;
