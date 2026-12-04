import type { OptionalSchema, Schema, Static } from "nano-pi-schema";
import type { Context } from "./context.ts";
import type { DefaultedSchema } from "./contracts.ts";
import { applyImmutable, type JsonValue, type Op } from "./delta.ts";
import { ChordError } from "./errors.ts";
import type { SqliteDatabase, SqliteRow, SqliteValue } from "./sqlite-node.ts";

/** 持久化文档检查点判断回调：决定本次提交后是否将最新全量快照写入 base 表并清空旧增量日志。 */
export type StoreCheckpointPredicate<T> = (
	value: T,
	ops: readonly Op[],
	stats: { readonly deltasSinceBase: number },
) => boolean;

/** SQLite 存储后端描述符。 */
export type Backend = {
	readonly kind: "sqlite";
	readonly db: SqliteDatabase;
};

/**
 * 持久化存储实例：持有底层 SQLite 连接并负责文档快照/增量与结构化表的统一落盘。
 *
 * 与官方 `@earendil-works/chord` 相比，省略了多后端抽象与后台压缩协程，
 * 直接围绕 `SqliteDatabase` 提供同步事务与重启恢复能力。
 */
export type Store = {
	readonly kind: "store";
	readonly db: SqliteDatabase;
	/** 关闭底层 SQLite 连接。 */
	close(ctx: Context): Promise<void>;
};

/** 将 `SqliteDatabase` 包装为 `openStore()` 可接受的 SQLite 后端。 */
export function sqliteBackend(db: SqliteDatabase): Backend {
	return { kind: "sqlite", db };
}

/**
 * 打开持久化存储，并初始化文档快照表（`chord_doc_base`）与增量日志表（`chord_doc_deltas`）。
 */
export async function openStore(backend: Backend, _ctx: Context): Promise<Store> {
	backend.db.exec(`
		CREATE TABLE IF NOT EXISTS chord_doc_base (
			doc_key TEXT PRIMARY KEY,
			version INTEGER NOT NULL,
			value_json TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS chord_doc_deltas (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			doc_key TEXT NOT NULL,
			ops_json TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_chord_doc_deltas_doc_key
			ON chord_doc_deltas (doc_key, id);
	`);

	let closed = false;
	return {
		kind: "store",
		db: backend.db,
		async close(_closeCtx: Context): Promise<void> {
			if (closed) return;
			closed = true;
			backend.db.close();
		},
	};
}

/** 从 SQLite 恢复持久化文档后的加载结果。 */
export type LoadedPersistedDoc<T extends JsonValue> = {
	/** 恢复出的最新文档值（若尚未落盘则为 `initial()` 的克隆）。 */
	readonly value: T;
	/** 自上次 base 快照以来累计重放的增量条数。 */
	readonly deltasSinceBase: number;
	/** 数据库中是否已存在该文档记录（供按键文档 `get()` 区分 `undefined`）。 */
	readonly exists: boolean;
};

/**
 * 从 SQLite 的 `chord_doc_base` 与 `chord_doc_deltas` 恢复一份持久化文档。
 *
 * 行为要求：
 * 1. 先按 `docKey` 查询 `chord_doc_base` 的 `value_json`，再按 `id ASC` 查询 `chord_doc_deltas` 的所有 `ops_json`；
 * 2. 若 base 与 deltas 均为空，返回 `{ value: structuredClone(initial()), deltasSinceBase: 0, exists: false }`；
 * 3. 若存在记录，以 base（无 base 时回退到 `structuredClone(initial())`）为起点，
 *    依次解析每条 `ops_json` 并调用 `applyImmutable(current, ops)` 重放，
 *    返回 `{ value, deltasSinceBase: deltaRows.length, exists: true }`。
 */
export function loadPersistedDocument<T extends JsonValue>(
	db: SqliteDatabase,
	docKey: string,
	initial: () => T,
): LoadedPersistedDoc<T> {
	const baseRow = db.prepare("SELECT value_json FROM chord_doc_base WHERE doc_key = ?").get(docKey);
	const deltaRows = db
		.prepare("SELECT ops_json FROM chord_doc_deltas WHERE doc_key = ? ORDER BY id ASC")
		.all(docKey);

	if (!baseRow && deltaRows.length === 0) {
		return {
			value: structuredClone(initial()),
			deltasSinceBase: 0,
			exists: false,
		};
	}

	let current: T = baseRow
		? (JSON.parse(String(baseRow.value_json)) as T)
		: structuredClone(initial());
	for (const row of deltaRows) {
		const ops = JSON.parse(String(row.ops_json)) as Op[];
		current = applyImmutable(current, ops);
	}

	return {
		value: current,
		deltasSinceBase: deltaRows.length,
		exists: true,
	};
}

/**
 * 将一次持久化文档提交写入 SQLite（追加增量日志或在满足 `checkpointWhen` 时执行检查点压缩）。
 *
 * 行为要求：
 * 1. 若 `ops.length === 0` 且文档已落盘，可直接返回原 `deltasSinceBase`；
 * 2. 计算 `nextDeltas = deltasSinceBase + 1`，并检查 `checkpointWhen?.(value, ops, { deltasSinceBase: nextDeltas })`：
 *    - 若需要检查点：用 `INSERT OR REPLACE INTO chord_doc_base` 写入完整 `JSON.stringify(value)`，
 *      并删除该 `docKey` 在 `chord_doc_deltas` 中的旧增量，返回 `0`；
 *    - 否则：向 `chord_doc_deltas` 插入一条 `(doc_key, ops_json)` 增量记录，返回 `nextDeltas`。
 */
export function persistDocumentCommit<T extends JsonValue>(
	db: SqliteDatabase,
	params: {
		readonly docKey: string;
		readonly version: number;
		readonly value: T;
		readonly ops: readonly Op[];
		readonly deltasSinceBase: number;
		readonly checkpointWhen?: StoreCheckpointPredicate<T>;
	},
): number {
	if (params.ops.length === 0) return params.deltasSinceBase;

	const nextDeltas = params.deltasSinceBase + 1;
	const shouldCheckpoint =
		params.checkpointWhen?.(params.value, params.ops, { deltasSinceBase: nextDeltas }) ?? false;

	if (shouldCheckpoint) {
		db.prepare(
			"INSERT OR REPLACE INTO chord_doc_base (doc_key, version, value_json) VALUES (?, ?, ?)",
		).run(params.docKey, params.version, JSON.stringify(params.value));
		db.prepare("DELETE FROM chord_doc_deltas WHERE doc_key = ?").run(params.docKey);
		return 0;
	}

	db.prepare("INSERT INTO chord_doc_deltas (doc_key, ops_json) VALUES (?, ?)").run(
		params.docKey,
		JSON.stringify(params.ops),
	);
	return nextDeltas;
}

// ============================================================================
// 结构化表（defineTable）、查询构建器（query / eq / prefix / add）与游标分页
// ============================================================================

/** 表列定义字典：每个键对应一个标量 Schema。 */
export type TableColumns = Record<string, Schema>;

/** 筛选出 `opt()` 声明的可选列键名。 */
type TableOptionalKeys<C extends TableColumns> = {
	[K in keyof C]: C[K] extends OptionalSchema<unknown> ? K : never;
}[keyof C];

/** 筛选出带 `{ default }` 选项的列键名。 */
type TableDefaultedKeys<C extends TableColumns> = {
	[K in keyof C]: C[K] extends DefaultedSchema<unknown> ? K : never;
}[keyof C];

/** 展平交叉类型以改善 IDE 悬停提示。 */
type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * 表中读取出的一行记录类型：带 `default` 的列为必填，仅 `opt()` 列为可选。
 *
 * 展开示例：对 `EditsTable`，`hits` 与 `done` 为必填 `number` / `boolean`，`note` 为 `string | undefined`。
 */
export type TableRow<C extends TableColumns> = Simplify<
	{ [K in Exclude<keyof C, TableOptionalKeys<C>>]: Static<C[K]> } & {
		[K in TableOptionalKeys<C>]?: Static<C[K]>;
	}
>;

/**
 * `tx.put()` 写入时接受的行类型：`opt()` 列与带 `{ default }` 的列均可省略。
 */
export type TableInsertRow<C extends TableColumns> = Simplify<
	{ [K in Exclude<keyof C, TableOptionalKeys<C> | TableDefaultedKeys<C>>]: Static<C[K]> } & {
		[K in TableOptionalKeys<C> | TableDefaultedKeys<C>]?: Static<C[K]>;
	}
>;

/** 表主键对象类型：只包含 `key` 数组里列出的主键列。 */
export type TableKeyObj<
	C extends TableColumns,
	K extends readonly (keyof C & string)[],
> = Simplify<{ [P in K[number]]: Static<C[P]> }>;

/** 查询与更新回调中代表单个列的表达式占位对象。 */
export type ColumnExpr<T = unknown> = {
	readonly kind: "col";
	readonly name: string;
	readonly _type?: T;
};

/** 传给 `where` / `orderBy` / `update` 回调的列代理字典，确保列名与类型在编译期受检。 */
export type TableColsProxy<C extends TableColumns> = {
	readonly [K in keyof C & string]: ColumnExpr<Static<C[K]>>;
};

/** 查询过滤条件 AST：支持精确匹配 `eq` 与前缀匹配 `prefix`。 */
export type Predicate =
	| { readonly kind: "eq"; readonly col: string; readonly value: unknown }
	| { readonly kind: "prefix"; readonly col: string; readonly value: string };

/** 原子数值累加表达式（用于 `tx.update` 中将列值原子加 `delta`）。 */
export type AddExpr = {
	readonly kind: "add";
	readonly col: string;
	readonly delta: number;
};

/** `tx.update()` / `tx.updateWhere()` 允许的列更新值：直接赋新值或使用 `add()` 原子累加。 */
export type TablePatch<C extends TableColumns> = {
	[K in keyof C]?: Static<C[K]> | (Static<C[K]> extends number ? AddExpr : never);
};

/** 结构化表定义描述符。 */
export type TableDefinition<
	C extends TableColumns = TableColumns,
	K extends readonly (keyof C & string)[] = readonly (keyof C & string)[],
> = {
	readonly kind: "table";
	readonly name: string;
	readonly version: number;
	readonly columns: C;
	readonly key: K;
	readonly indexes: Readonly<Record<string, readonly (keyof C & string)[]>>;
};

/** 不可变表查询描述符。 */
export type TableQuery<C extends TableColumns = TableColumns> = {
	readonly kind: "table-query";
	readonly table: TableDefinition<C>;
	readonly predicates: readonly Predicate[];
	readonly order?: { readonly col: string; readonly dir: "asc" | "desc" };
	/** 追加一条过滤条件并返回新的不可变查询对象。 */
	where(fn: (cols: TableColsProxy<C>) => Predicate): TableQuery<C>;
	/** 指定排序列与方向并返回新的不可变查询对象。 */
	orderBy(fn: (cols: TableColsProxy<C>) => ColumnExpr, dir?: "asc" | "desc"): TableQuery<C>;
};

/** `table.page()` 返回的分页结果：包含当前页条目及可选的不透明下一页游标。 */
export type Page<T> = {
	readonly items: T[];
	readonly next?: string;
};

/** 表运行时句柄：支持按主键读取、游标分页查询与条件计数。 */
export type Table<
	C extends TableColumns = TableColumns,
	K extends readonly (keyof C & string)[] = readonly (keyof C & string)[],
> = {
	readonly kind: "table-handle";
	readonly def: TableDefinition<C, K>;
	get(key: TableKeyObj<C, K>, ctx: Context): Promise<TableRow<C> | undefined>;
	page(
		q: TableQuery<C>,
		limit: number,
		ctx: Context,
		options?: { readonly after?: string },
	): Promise<Page<TableRow<C>>>;
	count(q: TableQuery<C>, ctx: Context): Promise<number>;
};

/** 事务内暂存的表写入操作联合类型。 */
export type TableWriteOp =
	| {
			readonly kind: "put";
			readonly def: TableDefinition;
			readonly row: Record<string, unknown>;
	  }
	| {
			readonly kind: "update";
			readonly def: TableDefinition;
			readonly key: Record<string, unknown>;
			readonly patch: Record<string, unknown>;
	  }
	| {
			readonly kind: "updateWhere";
			readonly def: TableDefinition;
			readonly predicate: Predicate;
			readonly patch: Record<string, unknown>;
	  };

/** 校验 SQL 标识符（表名/列名/索引名），只允许字母、数字与下划线，防止 SQL 注入。 */
function assertSafeIdent(name: string): string {
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
		throw new ChordError("invalid", `非法 SQL 标识符：${name}`);
	}
	return `"${name}"`;
}

/** 根据列定义构造列代理对象，供 `where` / `orderBy` / `update` 回调使用。 */
export function createColsProxy<C extends TableColumns>(
	def: TableDefinition<C>,
): TableColsProxy<C> {
	const proxy: Record<string, ColumnExpr> = {};
	for (const colName of Object.keys(def.columns)) {
		proxy[colName] = { kind: "col", name: colName };
	}
	return proxy as TableColsProxy<C>;
}

/** 构造精确相等过滤条件（`col = ?`）。 */
export function eq<T>(col: ColumnExpr<T>, value: T): Predicate {
	return { kind: "eq", col: col.name, value };
}

/** 构造字符串前缀匹配条件（`col LIKE ? ESCAPE '\'`）。 */
export function prefix(col: ColumnExpr<string>, value: string): Predicate {
	return { kind: "prefix", col: col.name, value };
}

/** 构造原子数值累加更新表达式（`col = col + ?`）。 */
export function add(col: ColumnExpr<number>, delta: number): AddExpr {
	return { kind: "add", col: col.name, delta };
}

/**
 * 声明一张结构化 SQLite 表，指定列 Schema、主键列与二级索引。
 *
 * 泛型中的 `const K` 保留主键数组的字面量元组类型，让 `TableKeyObj` 精确推导出主键字段名。
 */
export function defineTable<C extends TableColumns, const K extends readonly (keyof C & string)[]>(
	name: string,
	spec: {
		version: number;
		columns: C;
		key: K;
		indexes?: Readonly<Record<string, readonly (keyof C & string)[]>>;
	},
): TableDefinition<C, K> {
	return {
		kind: "table",
		name,
		version: spec.version,
		columns: spec.columns,
		key: spec.key,
		indexes: spec.indexes ?? {},
	};
}

/** 基于表定义构建一条不可变查询。 */
export function query<C extends TableColumns, K extends readonly (keyof C & string)[]>(
	def: TableDefinition<C, K>,
): TableQuery<C> {
	const makeQuery = (
		predicates: readonly Predicate[],
		order?: { readonly col: string; readonly dir: "asc" | "desc" },
	): TableQuery<C> => ({
		kind: "table-query",
		table: def as unknown as TableDefinition<C>,
		predicates,
		order,
		where(fn) {
			return makeQuery(
				[...predicates, fn(createColsProxy(def as unknown as TableDefinition<C>))],
				order,
			);
		},
		orderBy(fn, dir = "asc") {
			const col = fn(createColsProxy(def as unknown as TableDefinition<C>));
			return makeQuery(predicates, { col: col.name, dir });
		},
	});
	return makeQuery([]);
}

/** 将 JS 标量值转换为 SQLite 可绑定的参数值（布尔值转为 `0` / `1`，`undefined` 转为 `null`）。 */
export function toSqlValue(value: unknown): SqliteValue {
	if (value === undefined || value === null) return null;
	if (typeof value === "boolean") return value ? 1 : 0;
	if (typeof value === "number" || typeof value === "string") return value;
	throw new ChordError("invalid", `不支持的表列值类型：${typeof value}`);
}

/** 将 SQLite 查出的原始行按列 Schema 还原为 TypeScript 对象（如 `0`/`1` 还原为布尔值，`null` 省略）。 */
export function fromSqlRow<C extends TableColumns>(
	row: SqliteRow,
	def: TableDefinition<C>,
): TableRow<C> {
	const out: Record<string, unknown> = {};
	for (const [colName, schema] of Object.entries(def.columns)) {
		const raw = row[colName];
		if (raw === null || raw === undefined) continue;
		if (schema.type === "boolean") {
			out[colName] = raw !== 0;
		} else {
			out[colName] = raw;
		}
	}
	return out as TableRow<C>;
}

/** 为写入行补全列定义上声明的默认值（`default`）。 */
export function applyColumnDefaults(
	row: Record<string, unknown>,
	def: TableDefinition,
): Record<string, unknown> {
	const filled: Record<string, unknown> = { ...row };
	for (const [colName, schema] of Object.entries(def.columns)) {
		if (filled[colName] === undefined && "default" in schema && schema.default !== undefined) {
			filled[colName] = schema.default;
		}
	}
	return filled;
}

/** 将列 Schema 类型映射为 SQLite 列声明类型。 */
function sqlColumnType(schema: Schema): string {
	switch (schema.type) {
		case "integer":
		case "boolean":
			return "INTEGER";
		case "number":
			return "REAL";
		default:
			return "TEXT";
	}
}

/** 在 SQLite 中确保物理表与声明的二级索引均已存在（幂等 DDL）。 */
export function ensureTableSchema(db: SqliteDatabase, def: TableDefinition): void {
	const tableIdent = assertSafeIdent(def.name);
	const colDefs = Object.entries(def.columns).map(
		([colName, schema]) => `${assertSafeIdent(colName)} ${sqlColumnType(schema)}`,
	);
	const pkCols = def.key.map((k) => assertSafeIdent(k)).join(", ");
	db.exec(
		`CREATE TABLE IF NOT EXISTS ${tableIdent} (${colDefs.join(", ")}, PRIMARY KEY (${pkCols}))`,
	);

	for (const [indexName, cols] of Object.entries(def.indexes)) {
		const idxIdent = assertSafeIdent(`idx_${def.name}_${indexName}`);
		const idxCols = cols.map((c) => assertSafeIdent(c)).join(", ");
		db.exec(`CREATE INDEX IF NOT EXISTS ${idxIdent} ON ${tableIdent} (${idxCols})`);
	}
}

/**
 * 将一组 `Predicate` 编译为参数化 SQL `WHERE` 子句与绑定参数数组。
 *
 * 行为要求：
 * 1. `predicates` 为空时返回 `{ sql: "", params: [] }`；
 * 2. `eq` 编译为 `"col" = ?`（值经 `toSqlValue()` 转换）；
 * 3. `prefix` 对 `%`、`_`、`\` 转义后追加 `%`，编译为 `"col" LIKE ? ESCAPE '\'`；
 * 4. 多条条件用 ` AND ` 连接并返回 `{ sql: " WHERE ...", params }`。
 */
export function compileWhereClause(predicates: readonly Predicate[]): {
	readonly sql: string;
	readonly params: SqliteValue[];
} {
	if (predicates.length === 0) return { sql: "", params: [] };

	const clauses: string[] = [];
	const params: SqliteValue[] = [];
	for (const predicate of predicates) {
		const colIdent = assertSafeIdent(predicate.col);
		if (predicate.kind === "eq") {
			clauses.push(`${colIdent} = ?`);
			params.push(toSqlValue(predicate.value));
		} else {
			const escaped = predicate.value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
			clauses.push(`${colIdent} LIKE ? ESCAPE '\\'`);
			params.push(`${escaped}%`);
		}
	}

	return { sql: ` WHERE ${clauses.join(" AND ")}`, params };
}

/**
 * 执行一次基于 Keyset 游标的分页查询。
 *
 * 行为要求：
 * 1. 构造完整排序列列表：若 `q.order` 存在则先按其列与方向排序，再追加未包含的主键列作为平局排序键（与主排序同向，无 `order` 时默认升序）；
 * 2. 若提供 `after`，使用 Base64URL 解码出上一页末行的排序元组 `cursorValues`，
 *    构造字典序比较条件（降序用 `<`，升序用 `>`，逐列展开 `OR` 组合）并入 `WHERE`；
 * 3. 使用 `LIMIT limit + 1` 查询：若返回行数大于 `limit`，截断前 `limit` 行并把第 `limit` 行的排序元组编码为 Base64URL 字符串作为 `next`。
 */
export function executeTablePage<C extends TableColumns, K extends readonly (keyof C & string)[]>(
	db: SqliteDatabase,
	def: TableDefinition<C, K>,
	q: TableQuery<C>,
	limit: number,
	after?: string,
): Page<TableRow<C>> {
	// 构造确定性全序排序列：主排序列在前，其余主键列作为平局排序键自动追加。
	const dir = q.order?.dir ?? "asc";
	const orderCols: Array<{ readonly col: string; readonly dir: "asc" | "desc" }> = [];
	if (q.order) {
		orderCols.push({ col: q.order.col, dir });
	}
	for (const pk of def.key) {
		if (!orderCols.some((o) => o.col === pk)) {
			orderCols.push({ col: pk, dir });
		}
	}

	const where = compileWhereClause(q.predicates);
	const conditions: string[] = where.sql ? [where.sql.slice(" WHERE ".length)] : [];
	const params: SqliteValue[] = [...where.params];

	// 若携带不透明游标 `after`，解码出上一页末行排序元组并构造字典序 Keyset 比较条件。
	if (after !== undefined) {
		let parsed: { v?: unknown };
		try {
			parsed = JSON.parse(Buffer.from(after, "base64url").toString("utf8")) as { v?: unknown };
		} catch {
			throw new ChordError("invalid", "无效的分页游标");
		}
		if (!Array.isArray(parsed.v) || parsed.v.length !== orderCols.length) {
			throw new ChordError("invalid", "分页游标与当前查询排序列不匹配");
		}
		const cursorValues = parsed.v as SqliteValue[];
		const branches: string[] = [];
		for (let i = 0; i < orderCols.length; i++) {
			const terms: string[] = [];
			for (let j = 0; j < i; j++) {
				terms.push(`${assertSafeIdent(orderCols[j].col)} = ?`);
				params.push(cursorValues[j]);
			}
			const cmp = orderCols[i].dir === "desc" ? "<" : ">";
			terms.push(`${assertSafeIdent(orderCols[i].col)} ${cmp} ?`);
			params.push(cursorValues[i]);
			branches.push(`(${terms.join(" AND ")})`);
		}
		conditions.push(`(${branches.join(" OR ")})`);
	}

	const tableIdent = assertSafeIdent(def.name);
	const whereSql = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
	const orderSql = orderCols
		.map((o) => `${assertSafeIdent(o.col)} ${o.dir.toUpperCase()}`)
		.join(", ");

	// 多取 1 行用于精确判断是否存在下一页，避免额外执行 COUNT(*)。
	const rows = db
		.prepare(`SELECT * FROM ${tableIdent}${whereSql} ORDER BY ${orderSql} LIMIT ?`)
		.all(...params, limit + 1);

	const hasMore = rows.length > limit;
	const pageRows = hasMore ? rows.slice(0, limit) : rows;
	const items = pageRows.map((row) => fromSqlRow(row, def as unknown as TableDefinition<C>));

	if (hasMore && pageRows.length > 0) {
		const lastRow = pageRows[pageRows.length - 1];
		const cursorValues = orderCols.map((o) => toSqlValue(lastRow[o.col]));
		const next = Buffer.from(JSON.stringify({ v: cursorValues }), "utf8").toString("base64url");
		return { items, next };
	}

	return { items };
}

/**
 * 在 SQLite 中执行单条暂存的表写入操作（`put`、`update` 或 `updateWhere`）。
 *
 * 行为要求：
 * 1. `put`：先用 `applyColumnDefaults()` 补全默认值，再执行 `INSERT OR REPLACE INTO ...`；
 * 2. `update`：遍历 `patch` 生成 `SET` 子句（若值为 `AddExpr` 则生成 `"col" = "col" + ?`，否则 `"col" = ?`），
 *    按主键列构造 `WHERE` 子句并执行 `UPDATE`；
 * 3. `updateWhere`：同样生成 `SET` 子句，结合 `compileWhereClause([op.predicate])` 执行批量 `UPDATE`。
 */
/** 将补丁对象编译为 `SET` 子句与参数列表，支持 `add()` 原子累加表达式。 */
function buildSetClause(patch: Record<string, unknown>): {
	readonly sql: string;
	readonly params: SqliteValue[];
} {
	const sets: string[] = [];
	const params: SqliteValue[] = [];
	for (const [col, val] of Object.entries(patch)) {
		const colIdent = assertSafeIdent(col);
		if (val !== null && typeof val === "object" && "kind" in val && val.kind === "add") {
			const addExpr = val as AddExpr;
			sets.push(`${colIdent} = ${assertSafeIdent(addExpr.col)} + ?`);
			params.push(addExpr.delta);
		} else {
			sets.push(`${colIdent} = ?`);
			params.push(toSqlValue(val));
		}
	}
	return { sql: sets.join(", "), params };
}

export function executeTableWriteOp(db: SqliteDatabase, op: TableWriteOp): void {
	const tableIdent = assertSafeIdent(op.def.name);

	if (op.kind === "put") {
		const filled = applyColumnDefaults(op.row, op.def);
		const colNames = Object.keys(op.def.columns);
		const colIdents = colNames.map((c) => assertSafeIdent(c)).join(", ");
		const placeholders = colNames.map(() => "?").join(", ");
		const values = colNames.map((c) => toSqlValue(filled[c]));
		db.prepare(`INSERT OR REPLACE INTO ${tableIdent} (${colIdents}) VALUES (${placeholders})`).run(
			...values,
		);
		return;
	}

	const setClause = buildSetClause(op.patch);
	if (!setClause.sql) return;

	if (op.kind === "update") {
		const pkClauses = op.def.key.map((k) => `${assertSafeIdent(k)} = ?`).join(" AND ");
		const pkParams = op.def.key.map((k) => toSqlValue(op.key[k]));
		db.prepare(`UPDATE ${tableIdent} SET ${setClause.sql} WHERE ${pkClauses}`).run(
			...setClause.params,
			...pkParams,
		);
		return;
	}

	const where = compileWhereClause([op.predicate]);
	db.prepare(`UPDATE ${tableIdent} SET ${setClause.sql}${where.sql}`).run(
		...setClause.params,
		...where.params,
	);
}

/**
 * 在单个 SQLite `BEGIN IMMEDIATE ... COMMIT` 事务中同步执行 `work()`；
 * 若 `work()` 抛出任何异常，自动执行 `ROLLBACK` 并向上透传原错误。
 */
export function runSqliteTransaction<R>(db: SqliteDatabase, work: () => R): R {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = work();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}

/** 创建表运行时句柄：初始化物理表与索引，并提供 `get`、`page` 与 `count` 查询方法。 */
export function createTableHandle<C extends TableColumns, K extends readonly (keyof C & string)[]>(
	db: SqliteDatabase,
	def: TableDefinition<C, K>,
): Table<C, K> {
	ensureTableSchema(db, def as unknown as TableDefinition);
	const tableIdent = assertSafeIdent(def.name);

	return {
		kind: "table-handle",
		def,
		async get(key, _ctx) {
			const clauses = def.key.map((col) => `${assertSafeIdent(col)} = ?`);
			const params = def.key.map((col) => toSqlValue((key as Record<string, unknown>)[col]));
			const row = db
				.prepare(`SELECT * FROM ${tableIdent} WHERE ${clauses.join(" AND ")}`)
				.get(...params);
			return row ? fromSqlRow(row, def as unknown as TableDefinition<C>) : undefined;
		},
		async page(q, limit, _ctx, options) {
			return executeTablePage(db, def, q, limit, options?.after);
		},
		async count(q, _ctx) {
			const where = compileWhereClause(q.predicates);
			const row = db
				.prepare(`SELECT COUNT(*) AS cnt FROM ${tableIdent}${where.sql}`)
				.get(...where.params);
			return Number(row?.cnt ?? 0);
		},
	};
}

/** 构造表查询的合法列校验与标识符引用辅助（供解答内部复用）。 */
export { assertSafeIdent };
