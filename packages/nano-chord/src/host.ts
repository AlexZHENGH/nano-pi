import { compile, obj, type Schema, type Static, type Validator } from "nano-pi-schema";
import { type Context, withCancel } from "./context.ts";
import {
	type ImplOf,
	isMethodDef,
	type LocalContract,
	type MemberDef,
	type Method,
	type ParamsOf,
	type Reference,
} from "./contracts.ts";
import type { JsonValue } from "./delta.ts";
import {
	createKeyedDocument,
	createSingletonDocument,
	type DocumentDefinition,
	type KeyedDocumentDef,
	type KeyedHandle,
	runTransaction,
	type SingletonDocumentDef,
	type SingletonHandle,
	type Tx,
} from "./documents.ts";
import { ChordError } from "./errors.ts";
import { createDerivedWatchable, type Watchable, type WatchHandle } from "./state.ts";
import {
	createTableHandle,
	type Store,
	type Table,
	type TableColumns,
	type TableDefinition,
} from "./store.ts";

/**
 * 对象工厂内部可用的上下文句柄。
 *
 * 提供文档领取（`document`）、结构化表领取（`table`）、惰性派生（`derive`）与原子事务（`tx`）；
 * 11.5 会继续在此扩展 `get()` 与 `job()`。
 */
export type Self = {
	/** 领取对象拥有的单例或按键文档句柄。 */
	document<S extends Schema>(def: KeyedDocumentDef<S>): KeyedHandle<Static<S> & JsonValue>;
	document<S extends Schema>(def: SingletonDocumentDef<S>): SingletonHandle<Static<S> & JsonValue>;
	/** 领取绑定到宿主 SQLite Store 的结构化表句柄（要求宿主配置 `store` 且合约为单例）。 */
	table<C extends TableColumns, K extends readonly (keyof C & string)[]>(
		def: TableDefinition<C, K>,
	): Table<C, K>;
	/** 从多个上游 `Watchable` 声明惰性纯计算派生视图。 */
	derive<S extends readonly Watchable<unknown>[], R>(
		sources: S,
		compute: (
			values: {
				[K in keyof S]: S[K] extends Watchable<infer V> ? V : never;
			},
		) => R,
	): Watchable<R>;
	/** 开启一笔跨多份文档与结构化表的原子事务；回调抛错时完整回滚。 */
	tx<R>(fn: (tx: Tx) => Promise<R>, ctx: Context): Promise<R>;
};

/** 切面注册阶段提供给 `defineFacet()` 回调的宿主注册器。 */
export type FacetHost = {
	/** 为指定本地合约注册对象工厂。 */
	serve<C extends LocalContract>(
		contract: C,
		factory: (params: ParamsOf<C>, self: Self) => ImplOf<C>,
	): void;
};

/** 插件面向单个宿主提供的切面声明。 */
export type Facet = {
	readonly kind: "facet";
	readonly setup: (host: FacetHost) => void;
};

/** 宿主构造选项。 */
export type HostOptions = {
	/** 可选的 SQLite 持久化存储；配置后支持 `persist: true` 文档与 `self.table()`。 */
	store?: Store;
	/** 后台异步错误回调（如监听回调抛错时触发）。 */
	onError?: (error: unknown) => void;
};

/** `host.load()` 接收的切面条目。 */
export type FacetEntry = {
	readonly name: string;
	readonly facet: Facet;
};

/** 受管对象宿主：负责加载切面、按需激活实例、维护引用计数与统一关闭。 */
export type Host = {
	/** 执行所有切面注册，并主动激活所有空参数（`params: {}`）合约。 */
	load(entries: readonly FacetEntry[], ctx: Context): Promise<void>;
	/** 按合约与参数获取活引用；相同参数复用同一实例并递增引用计数。 */
	get<C extends LocalContract>(
		contract: C,
		params: ParamsOf<C>,
		ctx: Context,
	): Promise<Reference<C>>;
	/** 关闭宿主并回收所有仍存活的受管对象实例。 */
	close(ctx: Context): Promise<void>;
};

/** 宿主内部保存的单个受管对象实例记录。 */
type ManagedInstance = {
	readonly key: string;
	readonly contract: LocalContract;
	readonly impl: Record<string, unknown>;
	readonly methodValidators: Map<string, Validator<unknown>>;
	refCount: number;
	ended: boolean;
};

/** 已注册的合约与工厂条目。 */
type Registration = {
	readonly contract: LocalContract;
	readonly paramsValidator: Validator<unknown>;
	readonly factory: (params: Record<string, unknown>, self: Self) => Record<string, unknown>;
};

/**
 * 将合约名称与 `params` 序列化为稳定的规范化键，保证属性顺序不同也能命中同一实例。
 */
function buildInstanceKey(contract: LocalContract, params: Record<string, unknown>): string {
	const sortedEntries = Object.keys(params)
		.sort()
		.map((k) => [k, params[k]]);
	return `${contract.name}@v${contract.version}:${JSON.stringify(sortedEntries)}`;
}

/** 为单个受管对象实例构造 `Self`，提供文档、表、派生与原子事务能力。 */
function createSelfContext(contract: LocalContract, store?: Store): Self {
	const docs = new Map<string, unknown>();
	const tables = new Map<string, unknown>();
	const isSingletonContract = Object.keys(contract.params).length === 0;
	const scope = `${contract.name}@v${contract.version}`;

	const runTx = <R>(fn: (tx: Tx) => Promise<R>, ctx: Context): Promise<R> =>
		runTransaction(fn, ctx, store);

	function document<S extends Schema>(def: KeyedDocumentDef<S>): KeyedHandle<Static<S> & JsonValue>;
	function document<S extends Schema>(
		def: SingletonDocumentDef<S>,
	): SingletonHandle<Static<S> & JsonValue>;
	function document(def: DocumentDefinition): unknown {
		const existing = docs.get(def.name);
		if (existing !== undefined) return existing;

		if (def.persist) {
			if (!store) {
				throw new ChordError("invalid", `持久化文档 ${def.name} 需要为 createHost() 配置 store`);
			}
			if (!isSingletonContract) {
				throw new ChordError(
					"invalid",
					`持久化文档 ${def.name} 只能声明在无参单例合约（params: {}）上`,
				);
			}
		}

		const persistence = def.persist && store ? { store, scope } : undefined;
		const created = def.keyed
			? createKeyedDocument(def, runTx, persistence)
			: createSingletonDocument(def, runTx, persistence);
		docs.set(def.name, created);
		return created;
	}

	function table<C extends TableColumns, K extends readonly (keyof C & string)[]>(
		def: TableDefinition<C, K>,
	): Table<C, K> {
		if (!store) {
			throw new ChordError("invalid", `结构化表 ${def.name} 需要为 createHost() 配置 store`);
		}
		if (!isSingletonContract) {
			throw new ChordError(
				"invalid",
				`结构化表 ${def.name} 只能声明在无参单例合约（params: {}）上`,
			);
		}
		const existing = tables.get(def.name);
		if (existing !== undefined) return existing as Table<C, K>;
		const created = createTableHandle(store.db, def);
		tables.set(def.name, created);
		return created;
	}

	return {
		document,
		table,
		derive: createDerivedWatchable,
		tx: runTx,
	};
}

/**
 * 声明一个插件切面（Facet）。
 *
 * 切面只记录注册回调，真正执行要等到宿主调用 `host.load()`。
 */
export function defineFacet(setup: (host: FacetHost) => void): Facet {
	return { kind: "facet", setup };
}

/**
 * 创建一个纯内存的对象运行时宿主。
 *
 * `createHost()` 不会启动子进程或网络监听，仅在当前 JavaScript 进程内存中管理对象生命周期。
 */
export function createHost(options: HostOptions = {}): Host {
	const registrations = new Map<string, Registration>();
	const instances = new Map<string, ManagedInstance>();
	const store = options.store;
	let closed = false;

	/** 确认宿主尚未关闭，否则抛出 `ChordError("closed")`。 */
	function assertOpen(): void {
		if (closed) {
			throw new ChordError("closed", "宿主已关闭，无法继续操作");
		}
	}

	/** 获取或按需激活 `(contract, params)` 对应的受管实例，并将引用计数加 1。 */
	function acquireInstance(
		contract: LocalContract,
		params: Record<string, unknown>,
	): ManagedInstance {
		const registration = registrations.get(contract.name);
		if (!registration) {
			throw new ChordError("not_found", `未注册合约：${contract.name}`);
		}

		const parsedParams = registration.paramsValidator.parse(params);
		if (!parsedParams.ok) {
			throw new ChordError(
				"invalid",
				`合约 ${contract.name} 参数不合法：${parsedParams.errors.map((e) => e.message).join("; ")}`,
				"schema",
			);
		}

		const key = buildInstanceKey(contract, params);
		const existing = instances.get(key);
		if (existing && !existing.ended) {
			existing.refCount += 1;
			return existing;
		}

		const impl = registration.factory(params, createSelfContext(contract, store));
		const methodValidators = new Map<string, Validator<unknown>>();
		for (const [memberName, memberDef] of Object.entries(contract.members)) {
			if (isMethodDef(memberDef) && memberDef.args !== undefined) {
				methodValidators.set(memberName, compile(memberDef.args));
			}
		}

		const created: ManagedInstance = {
			key,
			contract,
			impl,
			methodValidators,
			refCount: 1,
			ended: false,
		};
		instances.set(key, created);
		return created;
	}

	/** 为受管实例包装一份活引用代理，并负责在释放时自动终止通过该引用建立的监听。 */
	function createLiveReference<C extends LocalContract>(instance: ManagedInstance): Reference<C> {
		let released = false;
		const activeWatchCancels = new Set<() => void>();

		function assertAlive(): void {
			if (released || instance.ended) {
				throw new ChordError("released", `活引用已释放，无法继续访问 ${instance.contract.name}`);
			}
		}

		const ref: Record<string, unknown> = {
			release(): void {
				if (released) return;
				released = true;
				for (const cancel of activeWatchCancels) cancel();
				activeWatchCancels.clear();
				if (instance.ended) return;
				instance.refCount -= 1;
				if (instance.refCount <= 0) {
					instance.ended = true;
					instances.delete(instance.key);
				}
			},
		};

		for (const [memberName, memberDef] of Object.entries(instance.contract.members)) {
			if (isMethodDef(memberDef)) {
				const rawFn = instance.impl[memberName] as (...fnArgs: unknown[]) => Promise<unknown>;
				const validator = instance.methodValidators.get(memberName);
				ref[memberName] = async (...callArgs: unknown[]) => {
					assertAlive();
					if (validator) {
						const parsed = validator.parse(callArgs[0]);
						if (!parsed.ok) {
							throw new ChordError(
								"invalid",
								`方法 ${instance.contract.name}.${memberName} 入参不合法：${parsed.errors.map((e) => e.message).join("; ")}`,
								"schema",
							);
						}
					}
					return rawFn(...callArgs);
				};
			} else {
				const watchable = instance.impl[memberName] as Watchable<unknown>;
				ref[memberName] = {
					get value(): unknown {
						assertAlive();
						return watchable.value;
					},
					async watch(ctx: Context): Promise<WatchHandle<unknown>> {
						assertAlive();
						const { context: scopedCtx, cancel } = withCancel(ctx);
						activeWatchCancels.add(cancel);
						const handle = await watchable.watch(scopedCtx);
						void handle.closed.finally(() => {
							activeWatchCancels.delete(cancel);
						});
						return handle;
					},
				};
			}
		}

		return ref as Reference<C>;
	}

	return {
		async load(entries, _ctx) {
			assertOpen();
			// 1. 构造 `registrar`（其 `serve(contract, factory)` 将合约、编译好的 `compile(obj(contract.params))`
			//    参数校验器与工厂存入 `registrations`），依次调用每个 `entry.facet.setup(registrar)`；
			const registrar: FacetHost = {
				serve(contract, factory) {
					registrations.set(contract.name, {
						contract,
						paramsValidator: compile(obj(contract.params)),
						factory: factory as unknown as (
							params: Record<string, unknown>,
							self: Self,
						) => Record<string, unknown>,
					});
				},
			};
			for (const entry of entries) {
				entry.facet.setup(registrar);
			}

			for (const registration of registrations.values()) {
				if (Object.keys(registration.contract.params).length === 0) {
					acquireInstance(registration.contract, {});
				}
			}
		},

		async get<C extends LocalContract>(
			contract: C,
			params: ParamsOf<C>,
			_ctx: Context,
		): Promise<Reference<C>> {
			assertOpen();
			const instance = acquireInstance(contract, params as Record<string, unknown>);
			return createLiveReference<C>(instance);
		},

		async close(_ctx) {
			if (closed) return;
			closed = true;
			for (const instance of instances.values()) {
				instance.ended = true;
				instance.refCount = 0;
			}
			instances.clear();
		},
	};
}

// 供 TypeScript 校验内部辅助类型被正常引用。
export type { MemberDef, Method };
