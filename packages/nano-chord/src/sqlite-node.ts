/** SQLite 预编译语句支持绑定的参数值类型。 */
export type SqliteValue = string | number | null | Uint8Array;

/** SQLite 查询返回的单行记录。 */
export type SqliteRow = Record<string, unknown>;

/** 精简的同步 SQLite 预编译语句接口，屏蔽不同驱动的细节差异。 */
export type SqliteStatement = {
	/** 执行写入语句（INSERT / UPDATE / DELETE），返回受影响行数。 */
	run(...params: SqliteValue[]): { readonly changes: number };
	/** 执行查询并返回首行；无匹配时返回 `undefined`。 */
	get(...params: SqliteValue[]): SqliteRow | undefined;
	/** 执行查询并返回全部结果行。 */
	all(...params: SqliteValue[]): SqliteRow[];
};

/**
 * 精简的同步 SQLite 数据库连接接口。
 *
 * 与官方 `@earendil-works/chord/sqlite/node` 保持相同职责：
 * 向上层 `sqliteBackend()` 提供 `exec`、`prepare` 与 `close` 三个原语。
 */
export type SqliteDatabase = {
	/** 执行一条或多条无返回结果的 DDL/事务控制语句。 */
	exec(sql: string): void;
	/** 预编译带 `?` 占位符的参数化 SQL 语句。 */
	prepare(sql: string): SqliteStatement;
	/** 关闭底层数据库连接。 */
	close(): void;
};

/** 打开 SQLite 数据库的可选配置。 */
export type OpenNodeSqliteOptions = {
	/** 为 `true` 时以 SQLite 只读模式打开（不建库、不写 WAL、不抢写锁）。 */
	readonly readOnly?: boolean;
};

/**
 * 使用 Node 内置 `node:sqlite` 打开指定路径（或 `":memory:"`）的 SQLite 数据库。
 *
 * 按需动态导入 `node:sqlite`，避免纯内存场景触发 Node 实验特性警告；
 * 对可写磁盘文件数据库自动开启 WAL 日志模式与忙等待超时，提升并发读写的稳定性。
 */
export async function openNodeSqliteDatabase(
	path: string,
	options: OpenNodeSqliteOptions = {},
): Promise<SqliteDatabase> {
	const { DatabaseSync } = await import("node:sqlite");
	const raw = options.readOnly
		? new DatabaseSync(path, { readOnly: true })
		: new DatabaseSync(path);

	// 可写磁盘文件数据库启用 WAL 模式与 5 秒忙等待；只读或内存数据库不执行写 PRAGMA。
	if (path !== ":memory:" && !options.readOnly) {
		raw.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
	}

	return {
		exec(sql: string): void {
			raw.exec(sql);
		},
		prepare(sql: string): SqliteStatement {
			const stmt = raw.prepare(sql);
			return {
				run(...params: SqliteValue[]) {
					const result = stmt.run(...params);
					return { changes: Number(result.changes ?? 0) };
				},
				get(...params: SqliteValue[]) {
					return stmt.get(...params) as SqliteRow | undefined;
				},
				all(...params: SqliteValue[]) {
					return stmt.all(...params) as SqliteRow[];
				},
			};
		},
		close(): void {
			raw.close();
		},
	};
}
