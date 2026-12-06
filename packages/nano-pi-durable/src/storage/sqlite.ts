import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Context as ChordContext } from "nano-chord/context";
import { openNodeSqliteDatabase, type SqliteDatabase } from "nano-chord/sqlite/node";
import type { CommitBatch, Storage, StorageSnapshot } from "../types.ts";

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
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: 完成 TODO 后删除这一行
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
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	async load(ctx: ChordContext): Promise<StorageSnapshot> {
		// 从 5 张表中读取并反序列化 StorageSnapshot。
		// TODO: 实现 SQLite 状态加载 load()
		throw new Error("请先实现 NodeSqliteStorage.load() 中的 SQLite 状态加载。");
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
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	async applyCommit(batch: CommitBatch, ctx: ChordContext): Promise<void> {
		// 校验只读模式，在 BEGIN IMMEDIATE ... COMMIT 事务内原子写入 5 张表并更新 commit 号。
		// TODO: 实现 SQLite 原子事务落盘 applyCommit()
		throw new Error("请先实现 NodeSqliteStorage.applyCommit() 中的 SQLite 原子事务落盘。");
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
