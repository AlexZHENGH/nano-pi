import type { Schema, Static } from "nano-pi-schema";
import type { Context } from "./context.ts";
import { applyImmutable, diffValues, type JsonValue, type Op } from "./delta.ts";
import {
	createWatchHandle,
	type InternalChangeListener,
	type Watchable,
	type WatchHandle,
} from "./state.ts";
import {
	createColsProxy,
	executeTableWriteOp,
	loadPersistedDocument,
	type Predicate,
	persistDocumentCommit,
	runSqliteTransaction,
	type Store,
	type TableColsProxy,
	type TableColumns,
	type TableDef,
	type TableHandle,
	type TableInsertRow,
	type TableKeyObj,
	type TablePatch,
	type TableWriteOp,
} from "./store.ts";

/** 持久化文档检查点判断回调（11.4 SQLite 存储时启用）。 */
export type CheckpointPredicate<T> = (
	value: T,
	ops: readonly Op[],
	stats: { readonly deltasSinceBase: number },
) => boolean;

/** 单例文档定义描述符。 */
export type SingletonDocumentDef<S extends Schema = Schema> = {
	readonly kind: "document";
	readonly name: string;
	readonly schema: S;
	readonly version: number;
	readonly initial: () => Static<S>;
	readonly keyed: false;
	readonly persist?: boolean;
	readonly checkpointWhen?: CheckpointPredicate<Static<S>>;
};

/** 按键多文档定义描述符。 */
export type KeyedDocumentDef<S extends Schema = Schema> = {
	readonly kind: "document";
	readonly name: string;
	readonly schema: S;
	readonly version: number;
	readonly initial: () => Static<S>;
	readonly keyed: true;
	readonly persist?: boolean;
	readonly checkpointWhen?: CheckpointPredicate<Static<S>>;
};

/** 文档定义联合类型。 */
export type DocumentDef<S extends Schema = Schema> = SingletonDocumentDef<S> | KeyedDocumentDef<S>;

/** 单例文档运行时句柄：本身即 `Watchable<T>`，并支持单文档快捷修改与重置。 */
export type SingletonDocumentHandle<T extends JsonValue = JsonValue> = Watchable<T> & {
	readonly kind: "singleton-document";
	readonly def: SingletonDocumentDef;
	change(fn: (draft: T) => void, ctx: Context): Promise<void>;
	retire(ctx: Context): Promise<void>;
};

/** 按键多文档运行时句柄：按字符串键读取、修改、删除与枚举。 */
export type KeyedDocumentHandle<T extends JsonValue = JsonValue> = {
	readonly kind: "keyed-document";
	readonly def: KeyedDocumentDef;
	get(key: string, ctx: Context): Promise<T | undefined>;
	change(key: string, fn: (draft: T) => void, ctx: Context): Promise<void>;
	retire(key: string, ctx: Context): Promise<void>;
	keys(ctx: Context): AsyncIterable<string>;
};

/** 原子事务句柄：用于在 `self.tx()` 回调内同时操作文档草稿与结构化表写入。 */
export type TxContext = {
	draft<T extends JsonValue>(doc: SingletonDocumentHandle<T>): Promise<T>;
	draft<T extends JsonValue>(doc: KeyedDocumentHandle<T>, key: string): Promise<T>;
	/** 向结构化表写入或覆盖一行（缺失列自动补默认值）。 */
	put<C extends TableColumns, K extends readonly (keyof C & string)[]>(
		table: TableHandle<C, K>,
		row: TableInsertRow<C>,
	): void;
	/** 按主键更新单行；支持直接传字段补丁，或传回调使用 `add()` 原子累加。 */
	update<C extends TableColumns, K extends readonly (keyof C & string)[]>(
		table: TableHandle<C, K>,
		key: TableKeyObj<C, K>,
		patch: TablePatch<C> | ((cols: TableColsProxy<C>) => TablePatch<C>),
	): void;
	/** 按过滤条件批量更新匹配行。 */
	updateWhere<C extends TableColumns, K extends readonly (keyof C & string)[]>(
		table: TableHandle<C, K>,
		predicate: (cols: TableColsProxy<C>) => Predicate,
		patch: TablePatch<C> | ((cols: TableColsProxy<C>) => TablePatch<C>),
	): void;
};

/** 内部文档存储槽，供事务协调器统一提交、落盘与广播。 */
export type InternalSingletonDoc<T extends JsonValue = JsonValue> = SingletonDocumentHandle<T> & {
	readonly _persistKey?: string;
	_getRaw(): T;
	_getDeltasSinceBase(): number;
	_setDeltasSinceBase(count: number): void;
	_commit(next: T, ops: readonly Op[]): void;
};

/** 内部按键文档存储槽。 */
export type InternalKeyedDoc<T extends JsonValue = JsonValue> = KeyedDocumentHandle<T> & {
	readonly _persistPrefix?: string;
	_getRaw(key: string): T | undefined;
	_getDeltasSinceBase(key: string): number;
	_setDeltasSinceBase(key: string, count: number): void;
	_commit(key: string, next: T): void;
	_delete(key: string): void;
};

/**
 * 声明一份单例或按键 JSON 文档。
 *
 * 通过函数重载区分 `keyed: true` 与默认单例，让 `self.document(def)` 返回精确的句柄类型。
 */
export function defineDocument<S extends Schema>(
	name: string,
	spec: {
		schema: S;
		version: number;
		initial: () => Static<S>;
		keyed: true;
		persist?: boolean;
		checkpointWhen?: CheckpointPredicate<Static<S>>;
	},
): KeyedDocumentDef<S>;
export function defineDocument<S extends Schema>(
	name: string,
	spec: {
		schema: S;
		version: number;
		initial: () => Static<S>;
		keyed?: false;
		persist?: boolean;
		checkpointWhen?: CheckpointPredicate<Static<S>>;
	},
): SingletonDocumentDef<S>;
export function defineDocument<S extends Schema>(
	name: string,
	spec: {
		schema: S;
		version: number;
		initial: () => Static<S>;
		keyed?: boolean;
		persist?: boolean;
		checkpointWhen?: CheckpointPredicate<Static<S>>;
	},
): DocumentDef<S> {
	if (spec.keyed === true) {
		return {
			kind: "document",
			name,
			schema: spec.schema,
			version: spec.version,
			initial: spec.initial,
			keyed: true,
			persist: spec.persist,
			checkpointWhen: spec.checkpointWhen,
		};
	}
	return {
		kind: "document",
		name,
		schema: spec.schema,
		version: spec.version,
		initial: spec.initial,
		keyed: false,
		persist: spec.persist,
		checkpointWhen: spec.checkpointWhen,
	};
}

/** 创建单例文档的内部存储实例（当 `def.persist` 为真且宿主配置了 `store` 时自动从 SQLite 恢复）。 */
export function createSingletonDocument<T extends JsonValue>(
	def: SingletonDocumentDef,
	runTx: <R>(fn: (tx: TxContext) => Promise<R>, ctx: Context) => Promise<R>,
	persistence?: { readonly store: Store; readonly scope: string },
): InternalSingletonDoc<T> {
	const persistKey =
		def.persist && persistence ? `${persistence.scope}:doc:${def.name}` : undefined;
	let deltasSinceBase = 0;
	let current: T;

	if (persistKey && persistence) {
		const loaded = loadPersistedDocument<T>(
			persistence.store.db,
			persistKey,
			() => def.initial() as T,
		);
		current = loaded.value;
		deltasSinceBase = loaded.deltasSinceBase;
	} else {
		current = structuredClone(def.initial()) as T;
	}

	const listeners = new Set<InternalChangeListener<T>>();

	const subscribe = (listener: InternalChangeListener<T>): (() => void) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};

	const handle: InternalSingletonDoc<T> = {
		kind: "singleton-document",
		def,
		_persistKey: persistKey,
		get value(): T {
			return current;
		},
		async watch(ctx: Context): Promise<WatchHandle<T>> {
			return createWatchHandle({ getValue: () => current, subscribe }, ctx);
		},
		_subscribe: subscribe,
		_getRaw(): T {
			return current;
		},
		_getDeltasSinceBase(): number {
			return deltasSinceBase;
		},
		_setDeltasSinceBase(count: number): void {
			deltasSinceBase = count;
		},
		_commit(next: T, ops: readonly Op[]): void {
			current = next;
			if (ops.length === 0) return;
			for (const listener of Array.from(listeners)) {
				listener(current, ops);
			}
		},
		async change(fn: (draft: T) => void, ctx: Context): Promise<void> {
			await runTx(async (tx) => {
				const draft = await tx.draft(handle);
				fn(draft);
			}, ctx);
		},
		async retire(_ctx: Context): Promise<void> {
			const reset = structuredClone(def.initial()) as T;
			const ops: Op[] = [["r", structuredClone(reset)]];
			handle._commit(reset, ops);
		},
	};

	return handle;
}

/** 创建按键多文档的内部存储实例（持久化模式下按需从 SQLite 懒加载单个键）。 */
export function createKeyedDocument<T extends JsonValue>(
	def: KeyedDocumentDef,
	runTx: <R>(fn: (tx: TxContext) => Promise<R>, ctx: Context) => Promise<R>,
	persistence?: { readonly store: Store; readonly scope: string },
): InternalKeyedDoc<T> {
	const persistPrefix =
		def.persist && persistence ? `${persistence.scope}:keyed:${def.name}:` : undefined;
	const entries = new Map<string, T>();
	const deltaCounts = new Map<string, number>();

	const loadKeyIfNeeded = (key: string): T | undefined => {
		if (entries.has(key)) return entries.get(key);
		if (!persistPrefix || !persistence) return undefined;
		const loaded = loadPersistedDocument<T>(
			persistence.store.db,
			`${persistPrefix}${key}`,
			() => def.initial() as T,
		);
		if (!loaded.exists) return undefined;
		entries.set(key, loaded.value);
		deltaCounts.set(key, loaded.deltasSinceBase);
		return loaded.value;
	};

	const handle: InternalKeyedDoc<T> = {
		kind: "keyed-document",
		def,
		_persistPrefix: persistPrefix,
		async get(key: string, _ctx: Context): Promise<T | undefined> {
			return loadKeyIfNeeded(key);
		},
		_getRaw(key: string): T | undefined {
			return loadKeyIfNeeded(key);
		},
		_getDeltasSinceBase(key: string): number {
			return deltaCounts.get(key) ?? 0;
		},
		_setDeltasSinceBase(key: string, count: number): void {
			deltaCounts.set(key, count);
		},
		_commit(key: string, next: T): void {
			entries.set(key, next);
		},
		_delete(key: string): void {
			entries.delete(key);
			deltaCounts.delete(key);
		},
		async change(key: string, fn: (draft: T) => void, ctx: Context): Promise<void> {
			await runTx(async (tx) => {
				const draft = await tx.draft(handle, key);
				fn(draft);
			}, ctx);
		},
		async retire(key: string, _ctx: Context): Promise<void> {
			entries.delete(key);
			deltaCounts.delete(key);
		},
		async *keys(_ctx: Context): AsyncIterable<string> {
			for (const key of entries.keys()) {
				yield key;
			}
		},
	};

	return handle;
}

/**
 * 执行一笔跨多份文档与结构化表的原子事务。
 *
 * - 当宿主配置了 SQLite `store` 且事务涉及持久化文档或表写入时，
 *   所有表 SQL 与文档快照/增量都会包裹在同一个 `runSqliteTransaction()` 内同步提交；
 * - 任意一步抛错时 SQLite 回滚且内存状态不发生任何变化。
 */
export async function runTransaction<R>(
	fn: (tx: TxContext) => Promise<R>,
	_ctx: Context,
	store?: Store,
): Promise<R> {
	const singletonDrafts = new Map<
		InternalSingletonDoc,
		{ readonly base: JsonValue; readonly draft: JsonValue }
	>();
	const keyedDrafts = new Map<
		InternalKeyedDoc,
		Map<string, { readonly base: JsonValue; readonly draft: JsonValue; readonly existed: boolean }>
	>();
	const tableOps: TableWriteOp[] = [];

	// 事务上下文：按文档（以及键）缓存克隆草稿，并暂存表写入操作。
	const tx: TxContext = {
		async draft<T extends JsonValue>(
			doc: SingletonDocumentHandle<T> | KeyedDocumentHandle<T>,
			key?: string,
		): Promise<T> {
			if (doc.kind === "singleton-document") {
				const internal = doc as unknown as InternalSingletonDoc;
				const existing = singletonDrafts.get(internal);
				if (existing) return existing.draft as T;
				const base = internal._getRaw();
				const draft = structuredClone(base);
				singletonDrafts.set(internal, { base, draft });
				return draft as T;
			}

			const internal = doc as unknown as InternalKeyedDoc;
			const k = key as string;
			let perKey = keyedDrafts.get(internal);
			if (!perKey) {
				perKey = new Map();
				keyedDrafts.set(internal, perKey);
			}
			const existingEntry = perKey.get(k);
			if (existingEntry) return existingEntry.draft as T;
			const current = internal._getRaw(k);
			const base = current ?? (structuredClone(internal.def.initial()) as JsonValue);
			const draft = structuredClone(base);
			perKey.set(k, { base, draft, existed: current !== undefined });
			return draft as T;
		},

		put(table, row) {
			tableOps.push({
				kind: "put",
				def: table.def as unknown as TableDef,
				row: row as Record<string, unknown>,
			});
		},

		update(table, key, patch) {
			const cols = createColsProxy(table.def);
			const resolved = typeof patch === "function" ? patch(cols) : patch;
			tableOps.push({
				kind: "update",
				def: table.def as unknown as TableDef,
				key: key as Record<string, unknown>,
				patch: resolved as Record<string, unknown>,
			});
		},

		updateWhere(table, predicate, patch) {
			const cols = createColsProxy(table.def);
			const resolved = typeof patch === "function" ? patch(cols) : patch;
			tableOps.push({
				kind: "updateWhere",
				def: table.def as unknown as TableDef,
				predicate: predicate(cols),
				patch: resolved as Record<string, unknown>,
			});
		},
	};

	// 若业务回调抛出异常，函数直接退出，暂存的草稿与表写入被自然丢弃。
	const result = await fn(tx);

	// 阶段 1：为所有单例与按键文档统一计算差分与结构共享的新值。
	const preparedSingletons: Array<{
		readonly doc: InternalSingletonDoc;
		readonly next: JsonValue;
		readonly ops: readonly Op[];
	}> = [];
	for (const [doc, { base, draft }] of singletonDrafts) {
		const ops = diffValues(base, draft);
		const next = applyImmutable(base, ops);
		preparedSingletons.push({ doc, next, ops });
	}

	const preparedKeyed: Array<{
		readonly doc: InternalKeyedDoc;
		readonly key: string;
		readonly next: JsonValue;
		readonly ops: readonly Op[];
		readonly existed: boolean;
	}> = [];
	for (const [doc, perKey] of keyedDrafts) {
		for (const [k, { base, draft, existed }] of perKey) {
			const ops = existed ? diffValues(base, draft) : ([["r", structuredClone(draft)]] as Op[]);
			const next = existed ? applyImmutable(base, ops) : draft;
			preparedKeyed.push({ doc, key: k, next, ops, existed });
		}
	}

	// 阶段 2：若涉及 SQLite 持久化文档或表操作，在单一 SQLite 事务内原子落盘。
	const hasPersistedDocs =
		preparedSingletons.some((item) => item.doc._persistKey !== undefined) ||
		preparedKeyed.some((item) => item.doc._persistPrefix !== undefined);

	if (store && (tableOps.length > 0 || hasPersistedDocs)) {
		const updatedSingletonDeltas: Array<{ doc: InternalSingletonDoc; count: number }> = [];
		const updatedKeyedDeltas: Array<{ doc: InternalKeyedDoc; key: string; count: number }> = [];

		runSqliteTransaction(store.db, () => {
			for (const op of tableOps) {
				executeTableWriteOp(store.db, op);
			}
			for (const { doc, key, next, ops } of preparedKeyed) {
				if (!doc._persistPrefix) continue;
				const nextCount = persistDocumentCommit(store.db, {
					docKey: `${doc._persistPrefix}${key}`,
					version: doc.def.version,
					value: next,
					ops,
					deltasSinceBase: doc._getDeltasSinceBase(key),
					checkpointWhen: doc.def.checkpointWhen,
				});
				updatedKeyedDeltas.push({ doc, key, count: nextCount });
			}
			for (const { doc, next, ops } of preparedSingletons) {
				if (!doc._persistKey) continue;
				const nextCount = persistDocumentCommit(store.db, {
					docKey: doc._persistKey,
					version: doc.def.version,
					value: next,
					ops,
					deltasSinceBase: doc._getDeltasSinceBase(),
					checkpointWhen: doc.def.checkpointWhen,
				});
				updatedSingletonDeltas.push({ doc, count: nextCount });
			}
		});

		for (const item of updatedKeyedDeltas) {
			item.doc._setDeltasSinceBase(item.key, item.count);
		}
		for (const item of updatedSingletonDeltas) {
			item.doc._setDeltasSinceBase(item.count);
		}
	}

	// 阶段 3：落盘成功后统一提交内存态并触发下游派生与监听广播。
	for (const { doc, key, next } of preparedKeyed) {
		doc._commit(key, next);
	}
	for (const { doc, next, ops } of preparedSingletons) {
		doc._commit(next, ops);
	}

	return result;
}
