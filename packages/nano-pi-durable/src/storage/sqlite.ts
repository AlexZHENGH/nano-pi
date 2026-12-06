import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Context as ChordContext } from "nano-chord/context";
import type { JsonValue, Op } from "nano-chord/delta";
import { openNodeSqliteDatabase, type SqliteDatabase } from "nano-chord/sqlite/node";
import { docStorageKey } from "../documents.ts";
import type {
	CommitBatch,
	ConversationRecord,
	DocRevision,
	EntryRecord,
	Storage,
	StorageSnapshot,
	TaskOwnership,
	TaskRecord,
	TaskStatus,
	TaskWait,
} from "../types.ts";

/** 打开 Node SQLite 持久化存储时的配置选项。 */
export type OpenNodeSqliteStorageOptions = {
	/** 为 `true` 时以只读模式打开（不建表、不写 WAL、拒绝一切 `applyCommit()` 写入）。 */
	readonly readOnly?: boolean;
};

/** 5 张核心持久化表的初始化 DDL。 */
const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS meta (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
	id TEXT PRIMARY KEY,
	parent_id TEXT,
	fork_commit INTEGER,
	created_at_commit INTEGER NOT NULL,
	metadata_json TEXT
);
CREATE TABLE IF NOT EXISTS entries (
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	id TEXT NOT NULL UNIQUE,
	conversation_id TEXT NOT NULL,
	type TEXT NOT NULL,
	data_json TEXT NOT NULL,
	commit_num INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS doc_revisions (
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	doc_name TEXT NOT NULL,
	scope TEXT NOT NULL,
	scope_key TEXT NOT NULL,
	history TEXT NOT NULL,
	commit_num INTEGER NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('base', 'delta')),
	content_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
	id TEXT PRIMARY KEY,
	kind TEXT NOT NULL,
	status TEXT NOT NULL,
	phase TEXT NOT NULL,
	input_json TEXT NOT NULL,
	state_json TEXT NOT NULL,
	output_json TEXT,
	error TEXT,
	wait_json TEXT,
	ownership_json TEXT NOT NULL,
	conversation_id TEXT,
	created_at_commit INTEGER NOT NULL,
	updated_at_commit INTEGER NOT NULL
);
`;

/**
 * 基于 `nano-chord/sqlite/node` 的单文件 SQLite 持久化存储后端。
 *
 * 将会话元数据、对话、条目、文档版本与任务状态分别落盘到 5 张规范化数据表中，
 * 每次 `applyCommit()` 都在单一 SQLite 写事务（`BEGIN IMMEDIATE ... COMMIT`）内原子生效。
 */
export class NodeSqliteStorage implements Storage {
	private readonly db: SqliteDatabase;
	private readonly readOnly: boolean;

	constructor(db: SqliteDatabase, readOnly: boolean) {
		this.db = db;
		this.readOnly = readOnly;
	}

	/**
	 * 从 5 张 SQLite 表加载全量会话快照。
	 *
	 * 规则：
	 * 1. 先检查 `ctx.abortSignal?.throwIfAborted()`；
	 * 2. 从 `meta` 表读取 `key = 'commit'` 的数值（缺失时默认 `0`）；
	 * 3. 分别按创建/插入顺序读取 `conversations`、`entries`（按 `seq ASC`）、
	 *    `doc_revisions`（按 `seq ASC`，以 `docStorageKey(doc_name, scope_key)` 分组，
	 *    按 `kind` 将 `content_json` 还原为 `base` 快照或 `delta` 补丁）与 `tasks`；
	 * 4. 还原所有 `*_json` 字段并返回 `StorageSnapshot`。
	 */
	async load(ctx: ChordContext): Promise<StorageSnapshot> {
		ctx.abortSignal?.throwIfAborted();

		const metaRow = this.db.prepare("SELECT value FROM meta WHERE key = ?").get("commit");
		const commit = metaRow ? Number(metaRow.value) : 0;

		const conversationRows = this.db
			.prepare(
				"SELECT id, parent_id, fork_commit, created_at_commit, metadata_json FROM conversations ORDER BY created_at_commit ASC, rowid ASC",
			)
			.all();
		const conversations: ConversationRecord[] = conversationRows.map((row) => ({
			id: String(row.id),
			...(row.parent_id !== null ? { parentId: String(row.parent_id) } : {}),
			...(row.fork_commit !== null ? { forkCommit: Number(row.fork_commit) } : {}),
			createdAtCommit: Number(row.created_at_commit),
			...(row.metadata_json !== null
				? { metadata: JSON.parse(String(row.metadata_json)) as JsonValue }
				: {}),
		}));

		const entryRows = this.db
			.prepare(
				"SELECT id, conversation_id, type, data_json, commit_num FROM entries ORDER BY seq ASC",
			)
			.all();
		const entries: EntryRecord[] = entryRows.map((row) => ({
			id: String(row.id),
			conversationId: String(row.conversation_id),
			type: String(row.type),
			data: JSON.parse(String(row.data_json)) as JsonValue,
			commit: Number(row.commit_num),
		}));

		const docRows = this.db
			.prepare(
				"SELECT doc_name, scope_key, commit_num, kind, content_json FROM doc_revisions ORDER BY seq ASC",
			)
			.all();
		const docRevisions: Record<string, DocRevision[]> = {};
		for (const row of docRows) {
			const key = docStorageKey(String(row.doc_name), String(row.scope_key));
			const list = docRevisions[key] ?? [];
			const kind = String(row.kind);
			const commitNum = Number(row.commit_num);
			// 按 kind 将 content_json 还原为基准快照（base）或 delta 补丁（delta）。
			if (kind === "base") {
				list.push({
					commit: commitNum,
					kind: "base",
					value: JSON.parse(String(row.content_json)) as JsonValue,
				});
			} else if (kind === "delta") {
				list.push({
					commit: commitNum,
					kind: "delta",
					ops: JSON.parse(String(row.content_json)) as Op[],
				});
			} else {
				throw new Error(`doc_revisions 中存在未知的修订类型 "${kind}"。`);
			}
			docRevisions[key] = list;
		}

		const taskRows = this.db
			.prepare(
				"SELECT id, kind, status, phase, input_json, state_json, output_json, error, wait_json, ownership_json, conversation_id, created_at_commit, updated_at_commit FROM tasks ORDER BY created_at_commit ASC, rowid ASC",
			)
			.all();
		const tasks: TaskRecord[] = taskRows.map((row) => ({
			id: String(row.id),
			kind: String(row.kind),
			status: String(row.status) as TaskStatus,
			phase: String(row.phase),
			input: JSON.parse(String(row.input_json)),
			state: JSON.parse(String(row.state_json)),
			...(row.output_json !== null ? { output: JSON.parse(String(row.output_json)) } : {}),
			...(row.error !== null ? { error: String(row.error) } : {}),
			...(row.wait_json !== null ? { wait: JSON.parse(String(row.wait_json)) as TaskWait } : {}),
			ownership: JSON.parse(String(row.ownership_json)) as TaskOwnership,
			...(row.conversation_id !== null ? { conversationId: String(row.conversation_id) } : {}),
			createdAtCommit: Number(row.created_at_commit),
			updatedAtCommit: Number(row.updated_at_commit),
		}));

		return { commit, conversations, entries, docRevisions, tasks };
	}

	/**
	 * 在单个 SQLite 写事务中原子应用一次提交批次。
	 *
	 * 规则：
	 * 1. 先检查 `ctx.abortSignal?.throwIfAborted()`；若 `this.readOnly` 为 `true`，立即抛出只读保护错误；
	 * 2. 开启 `BEGIN IMMEDIATE` 事务（异常时在 `catch` 中执行 `ROLLBACK` 并继续抛错）；
	 * 3. 读取 `meta` 中当前提交号，校验 `batch.commit === currentCommit + 1`；
	 * 4. 依次写入 `batch.conversations`、`batch.entries`、`batch.docWrites`
	 *    （`history === "latest"` 时先删除同 `doc_name + scope_key` 旧记录再插入）与 `batch.tasks`（`INSERT OR REPLACE`）；
	 * 5. 更新 `meta` 表中的 `commit` 为 `batch.commit`，最后执行 `COMMIT`。
	 */
	async applyCommit(batch: CommitBatch, ctx: ChordContext): Promise<void> {
		ctx.abortSignal?.throwIfAborted();
		if (this.readOnly) {
			throw new Error("NodeSqliteStorage 以 readOnly 模式打开，禁止写入提交。");
		}

		this.db.exec("BEGIN IMMEDIATE");
		try {
			const metaRow = this.db.prepare("SELECT value FROM meta WHERE key = ?").get("commit");
			const currentCommit = metaRow ? Number(metaRow.value) : 0;
			if (batch.commit !== currentCommit + 1) {
				throw new Error(
					`SQLite 提交号不连续：期望 ${currentCommit + 1}，实际收到 ${batch.commit}。`,
				);
			}

			const insertConv = this.db.prepare(
				"INSERT INTO conversations (id, parent_id, fork_commit, created_at_commit, metadata_json) VALUES (?, ?, ?, ?, ?)",
			);
			for (const conv of batch.conversations) {
				insertConv.run(
					conv.id,
					conv.parentId ?? null,
					conv.forkCommit ?? null,
					conv.createdAtCommit,
					conv.metadata !== undefined ? JSON.stringify(conv.metadata) : null,
				);
			}

			const insertEntry = this.db.prepare(
				"INSERT INTO entries (id, conversation_id, type, data_json, commit_num) VALUES (?, ?, ?, ?, ?)",
			);
			for (const entry of batch.entries) {
				insertEntry.run(
					entry.id,
					entry.conversationId,
					entry.type,
					JSON.stringify(entry.data),
					entry.commit,
				);
			}

			const deleteLatestDoc = this.db.prepare(
				"DELETE FROM doc_revisions WHERE doc_name = ? AND scope_key = ?",
			);
			const insertDoc = this.db.prepare(
				"INSERT INTO doc_revisions (doc_name, scope, scope_key, history, commit_num, kind, content_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
			);
			for (const write of batch.docWrites) {
				if (write.history === "latest") {
					deleteLatestDoc.run(write.docName, write.scopeKey);
				}
				// base 修订写入完整文档快照，delta 修订只写入相对上一版本的 delta 补丁。
				const contentJson = JSON.stringify(
					write.revision.kind === "base" ? write.revision.value : write.revision.ops,
				);
				insertDoc.run(
					write.docName,
					write.scope,
					write.scopeKey,
					write.history,
					write.revision.commit,
					write.revision.kind,
					contentJson,
				);
			}

			const upsertTask = this.db.prepare(
				"INSERT OR REPLACE INTO tasks (id, kind, status, phase, input_json, state_json, output_json, error, wait_json, ownership_json, conversation_id, created_at_commit, updated_at_commit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
			);
			for (const task of batch.tasks) {
				upsertTask.run(
					task.id,
					task.kind,
					task.status,
					task.phase,
					JSON.stringify(task.input),
					JSON.stringify(task.state),
					task.output !== undefined ? JSON.stringify(task.output) : null,
					task.error ?? null,
					task.wait !== undefined ? JSON.stringify(task.wait) : null,
					JSON.stringify(task.ownership),
					task.conversationId ?? null,
					task.createdAtCommit,
					task.updatedAtCommit,
				);
			}

			this.db
				.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)")
				.run("commit", String(batch.commit));

			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	async close(_ctx: ChordContext): Promise<void> {
		this.db.close();
	}
}

/**
 * 打开一个基于 Node 内置 `node:sqlite` 的 `Storage` 实例。
 *
 * 可写磁盘文件会自动创建父目录、启用 WAL 模式并初始化 5 张数据表；
 * 只读模式不会创建文件、不写 WAL、也不执行建表语句。
 */
export async function openNodeSqliteStorage(
	path: string,
	options: OpenNodeSqliteStorageOptions = {},
): Promise<NodeSqliteStorage> {
	const readOnly = options.readOnly ?? false;
	if (!readOnly && path !== ":memory:") {
		await mkdir(dirname(path), { recursive: true });
	}
	const db = await openNodeSqliteDatabase(path, { readOnly });
	if (!readOnly) {
		db.exec(SCHEMA_DDL);
	}
	return new NodeSqliteStorage(db, readOnly);
}
