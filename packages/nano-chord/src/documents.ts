import type { Schema, Static } from "nano-pi-schema";
import type { Context } from "./context.ts";
import { applyImmutable, diffValues, type JsonValue, type Op } from "./delta.ts";
import {
	createWatchHandle,
	type InternalChangeListener,
	type Watchable,
	type WatchHandle,
} from "./state.ts";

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

/** 原子事务句柄：用于在 `self.tx()` 回调内获取并修改任意份文档草稿。 */
export type TxContext = {
	draft<T extends JsonValue>(doc: SingletonDocumentHandle<T>): Promise<T>;
	draft<T extends JsonValue>(doc: KeyedDocumentHandle<T>, key: string): Promise<T>;
};

/** 内部文档存储槽，供事务协调器统一提交与广播。 */
export type InternalSingletonDoc<T extends JsonValue = JsonValue> = SingletonDocumentHandle<T> & {
	_getRaw(): T;
	_commit(next: T, ops: readonly Op[]): void;
};

/** 内部按键文档存储槽。 */
export type InternalKeyedDoc<T extends JsonValue = JsonValue> = KeyedDocumentHandle<T> & {
	_getRaw(key: string): T | undefined;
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

/** 创建单例文档的内部存储实例。 */
export function createSingletonDocument<T extends JsonValue>(
	def: SingletonDocumentDef,
	runTx: <R>(fn: (tx: TxContext) => Promise<R>, ctx: Context) => Promise<R>,
): InternalSingletonDoc<T> {
	let current = structuredClone(def.initial()) as T;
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

/** 创建按键多文档的内部存储实例。 */
export function createKeyedDocument<T extends JsonValue>(
	def: KeyedDocumentDef,
	runTx: <R>(fn: (tx: TxContext) => Promise<R>, ctx: Context) => Promise<R>,
): InternalKeyedDoc<T> {
	const entries = new Map<string, T>();

	const handle: InternalKeyedDoc<T> = {
		kind: "keyed-document",
		def,
		async get(key: string, _ctx: Context): Promise<T | undefined> {
			return entries.get(key);
		},
		_getRaw(key: string): T | undefined {
			return entries.get(key);
		},
		_commit(key: string, next: T): void {
			entries.set(key, next);
		},
		_delete(key: string): void {
			entries.delete(key);
		},
		async change(key: string, fn: (draft: T) => void, ctx: Context): Promise<void> {
			await runTx(async (tx) => {
				const draft = await tx.draft(handle, key);
				fn(draft);
			}, ctx);
		},
		async retire(key: string, _ctx: Context): Promise<void> {
			entries.delete(key);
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
 * 执行一笔跨多份文档的原子事务。
 *
 * 行为要求：
 * 1. `tx.draft(doc)` 对单例文档首次调用时从 `doc._getRaw()` 克隆一份草稿并缓存，
 *    同笔事务内再次调用同一文档返回同一草稿对象；
 * 2. `tx.draft(keyedDoc, key)` 对按键文档首次调用时，若该键已存在则克隆现值，否则克隆 `def.initial()`；
 * 3. 若 `fn(tx)` 抛出异常，直接向外透传且**绝不提交任何草稿**（天然原子回滚）；
 * 4. 若 `fn(tx)` 正常返回，先统一计算所有单例草稿的 `ops = diffValues(base, draft)` 与
 *    `next = applyImmutable(base, ops)`，再一次性将全部单例与按键文档提交生效并触发通知。
 */
export async function runTransaction<R>(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	fn: (tx: TxContext) => Promise<R>,
	_ctx: Context,
): Promise<R> {
	// TODO: 实现多文档草稿暂存、异常原子回滚以及成功后的统一差分提交与通知。
	void applyImmutable;
	void diffValues;
	throw new Error("尚未实现 runTransaction()");
}
