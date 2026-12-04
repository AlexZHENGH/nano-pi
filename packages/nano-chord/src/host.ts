import { compile, obj, type Schema, type Static, type Validator } from "nano-pi-schema";
import { BACKGROUND_CONTEXT, type Context, withCancel } from "./context.ts";
import {
	type AdmitDecision,
	type HostAddress,
	type ImplOf,
	isMethodDef,
	type LocalContract,
	type MemberDef,
	type MethodDef,
	type ParamsOf,
	type Reference,
	type RemoteContract,
	type RemoteImplOf,
	type RemoteParamsOf,
	type RemoteReference,
} from "./contracts.ts";
import type { JsonValue } from "./delta.ts";
import {
	createKeyedDocument,
	createSingletonDocument,
	type DocumentDef,
	type KeyedDocumentDef,
	type KeyedDocumentHandle,
	runTransaction,
	type SingletonDocumentDef,
	type SingletonDocumentHandle,
	type TxContext,
} from "./documents.ts";
import { ChordError, type ChordErrorCode, isChordError } from "./errors.ts";
import { createJobHandle, type JobDef, type JobHandle, type JobHandlers } from "./jobs.ts";
import {
	assertRemoteMethodAllowed,
	createRemoteStateCell,
	expandGrantedTicks,
	isGatedMember,
	type Link,
	type LinkFrame,
	type RemoteStateCell,
} from "./link.ts";
import { createDerivedWatchable, type Watchable, type WatchHandle } from "./state.ts";
import {
	createTableHandle,
	type Store,
	type TableColumns,
	type TableDef,
	type TableHandle,
} from "./store.ts";

/**
 * 对象工厂内部可用的上下文句柄。
 *
 * 提供文档领取（`document`）、结构化表领取（`table`）、惰性派生（`derive`）、
 * 原子事务（`tx`）、宿主内本地依赖引用（`get`）与作业（`job`）。
 */
export type SelfContext = {
	/** 领取对象拥有的单例或按键文档句柄。 */
	document<S extends Schema>(def: KeyedDocumentDef<S>): KeyedDocumentHandle<Static<S> & JsonValue>;
	document<S extends Schema>(
		def: SingletonDocumentDef<S>,
	): SingletonDocumentHandle<Static<S> & JsonValue>;
	/** 领取绑定到宿主 SQLite Store 的结构化表句柄（要求宿主配置 `store` 且合约为单例）。 */
	table<C extends TableColumns, K extends readonly (keyof C & string)[]>(
		def: TableDef<C, K>,
	): TableHandle<C, K>;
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
	tx<R>(fn: (tx: TxContext) => Promise<R>, ctx: Context): Promise<R>;
	/** 同步获取同一宿主内的本地依赖对象引用，其生命周期自动绑定到当前对象。 */
	get<C extends LocalContract>(contract: C, params: ParamsOf<C>): Reference<C>;
	/** 为当前对象注册一个作业句柄（`start` / `abort`）。 */
	job<TArgs extends Schema, TResult extends Schema, TState extends Schema>(
		def: JobDef<TArgs, TResult, TState>,
		handlers: JobHandlers<Static<TArgs>, Static<TResult>, Static<TState> & JsonValue>,
	): JobHandle<Static<TArgs>>;
};

/** 切面注册阶段提供给 `defineFacet()` 回调的宿主注册器。 */
export type FacetRegistrar<P = unknown> = {
	/** 为指定本地合约注册对象工厂。 */
	serve<C extends LocalContract>(
		contract: C,
		factory: (params: ParamsOf<C>, self: SelfContext) => ImplOf<C>,
	): void;
	/** 为指定远程合约注册按身份定制的对象工厂与 `admit` 准入策略。 */
	serve<C extends RemoteContract>(
		contract: C,
		factory: (
			params: RemoteParamsOf<C>,
			principal: P,
			admitted: AdmitDecision,
			self: SelfContext,
		) => RemoteImplOf<C>,
		options: {
			readonly admit: (params: RemoteParamsOf<C>, principal: P) => Watchable<AdmitDecision>;
		},
	): void;
};

/** 插件面向单个宿主提供的切面声明。 */
export type Facet<P = unknown> = {
	readonly kind: "facet";
	readonly setup: (registrar: FacetRegistrar<P>) => void;
};

/** 宿主构造选项。 */
export type HostOptions<P = unknown> = {
	/** 可选的宿主地址（如 `Server()`），用于标识服务端宿主身份。 */
	address?: HostAddress;
	/** 可选的当前宿主默认调用身份。 */
	principal?: P;
	/** 可选的 SQLite 持久化存储；配置后支持 `persist: true` 文档与 `self.table()`。 */
	store?: Store;
	/** 后台异步错误回调（如监听回调抛错时触发）。 */
	onError?: (error: unknown) => void;
};

/** `host.load()` 接收的切面条目。 */
export type FacetEntry<P = unknown> = {
	readonly name: string;
	readonly facet: Facet<P>;
};

/** 受管对象宿主：负责加载切面、按需激活实例、维护引用计数、跨宿主 Link 通信与统一关闭。 */
export type Host<P = unknown> = {
	/** 执行所有切面注册，并主动激活所有空参数（`params: {}`）本地合约。 */
	load(entries: readonly FacetEntry<P>[], ctx: Context): Promise<void>;
	/** 按本地或远程合约获取活引用。 */
	get<C extends LocalContract>(
		contract: C,
		params: ParamsOf<C>,
		ctx: Context,
	): Promise<Reference<C>>;
	get<C extends RemoteContract>(
		contract: C,
		params: RemoteParamsOf<C>,
		ctx: Context,
	): Promise<RemoteReference<C>>;
	/** 服务端接入一条来自客户端的 Link，并由服务端权威盖上 `principal` 身份。 */
	accept(link: Link, options: { readonly principal: P }, ctx: Context): void;
	/** 客户端连接到远端宿主的 Link。 */
	connect(link: Link, options: { readonly principal: P }, ctx: Context): void;
	/** 关闭宿主、断开所有 Link 并回收全部受管对象实例。 */
	close(ctx: Context): Promise<void>;
};

/** 宿主内部保存的单个受管对象实例记录。 */
type ManagedInstance = {
	readonly key: string;
	readonly contract: LocalContract;
	readonly impl: Record<string, unknown>;
	readonly methodValidators: Map<string, Validator<unknown>>;
	readonly cleanup: () => void;
	refCount: number;
	ended: boolean;
};

/** 已注册的本地合约与工厂条目。 */
type LocalRegistration = {
	readonly contract: LocalContract;
	readonly paramsValidator: Validator<unknown>;
	readonly factory: (params: Record<string, unknown>, self: SelfContext) => Record<string, unknown>;
};

/** 已注册的远程合约、准入函数与工厂条目。 */
type RemoteRegistration<P> = {
	readonly contract: RemoteContract;
	readonly paramsValidator: Validator<unknown>;
	readonly admit: (params: Record<string, unknown>, principal: P) => Watchable<AdmitDecision>;
	readonly factory: (
		params: Record<string, unknown>,
		principal: P,
		admitted: AdmitDecision,
		self: SelfContext,
	) => Record<string, unknown>;
};

/** 客户端侧已连接的一条出站 Link 及其请求/句柄路由表。 */
type ClientLinkSession = {
	readonly link: Link;
	nextReqId: number;
	readonly pending: Map<
		number,
		{ resolve: (frame: LinkFrame) => void; reject: (error: unknown) => void }
	>;
	readonly handles: Map<number, Map<string, RemoteStateCell>>;
	readonly unsubscribe: () => void;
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

/**
 * 声明一个插件切面（Facet）。
 *
 * 切面只记录注册回调，真正执行要等到宿主调用 `host.load()`。
 */
export function defineFacet<P = unknown>(setup: (registrar: FacetRegistrar<P>) => void): Facet<P> {
	return { kind: "facet", setup };
}

/**
 * 创建一个对象运行时宿主。
 *
 * 支持本地受管对象、SQLite 持久化存储、跨宿主 `Link`（`accept`/`connect`）与作业（`Job`）。
 */
export function createHost<P = unknown>(options: HostOptions<P> = {}): Host<P> {
	const localRegistrations = new Map<string, LocalRegistration>();
	const remoteRegistrations = new Map<string, RemoteRegistration<P>>();
	const instances = new Map<string, ManagedInstance>();
	const activeLinks = new Set<Link>();
	const serverCleanups = new Set<() => void>();
	const clientSessions: ClientLinkSession[] = [];
	const store = options.store;
	let closed = false;

	/** 确认宿主尚未关闭，否则抛出 `ChordError("closed")`。 */
	function assertOpen(): void {
		if (closed) {
			throw new ChordError("closed", "宿主已关闭，无法继续操作");
		}
	}

	/** 为单个本地或远程实例构造 `SelfContext`，并追踪通过 `self.get()` 持有的子引用。 */
	function createSelfContext(
		scope: string,
		isSingletonContract: boolean,
	): { readonly self: SelfContext; readonly cleanup: () => void } {
		const docs = new Map<string, unknown>();
		const tables = new Map<string, unknown>();
		const childRefs: Array<{ release(): void }> = [];

		const runTx = <R>(fn: (tx: TxContext) => Promise<R>, ctx: Context): Promise<R> =>
			runTransaction(fn, ctx, store);

		function document<S extends Schema>(
			def: KeyedDocumentDef<S>,
		): KeyedDocumentHandle<Static<S> & JsonValue>;
		function document<S extends Schema>(
			def: SingletonDocumentDef<S>,
		): SingletonDocumentHandle<Static<S> & JsonValue>;
		function document(def: DocumentDef): unknown {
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
			def: TableDef<C, K>,
		): TableHandle<C, K> {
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
			if (existing !== undefined) return existing as TableHandle<C, K>;
			const created = createTableHandle(store.db, def);
			tables.set(def.name, created);
			return created;
		}

		function getLocal<C extends LocalContract>(contract: C, params: ParamsOf<C>): Reference<C> {
			const instance = acquireInstance(contract, params as Record<string, unknown>);
			const ref = createLiveReference<C>(instance);
			childRefs.push(ref);
			return ref;
		}

		const self: SelfContext = {
			document,
			table,
			derive: createDerivedWatchable,
			tx: runTx,
			get: getLocal,
			job: (def, handlers) => createJobHandle(def, handlers, runTx),
		};

		return {
			self,
			cleanup: () => {
				for (const ref of childRefs) ref.release();
				childRefs.length = 0;
			},
		};
	}

	/** 获取或按需激活 `(contract, params)` 对应的受管实例，并将引用计数加 1。 */
	function acquireInstance(
		contract: LocalContract,
		params: Record<string, unknown>,
	): ManagedInstance {
		const registration = localRegistrations.get(contract.name);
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

		const scope = `${contract.name}@v${contract.version}`;
		const isSingleton = Object.keys(contract.params).length === 0;
		const { self, cleanup } = createSelfContext(scope, isSingleton);
		const impl = registration.factory(params, self);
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
			cleanup,
			refCount: 1,
			ended: false,
		};
		instances.set(key, created);
		return created;
	}

	/** 为本地受管实例包装一份活引用代理，并负责在释放时自动终止通过该引用建立的监听。 */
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
					instance.cleanup();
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
					_subscribe: watchable._subscribe,
				};
			}
		}

		return ref as Reference<C>;
	}

	/** 通过客户端已连接的 Link 发送请求帧并等待匹配的响应帧。 */
	function sendClientRequest(
		session: ClientLinkSession,
		makeFrame: (reqId: number) => LinkFrame,
	): Promise<LinkFrame> {
		const reqId = ++session.nextReqId;
		return new Promise<LinkFrame>((resolve, reject) => {
			session.pending.set(reqId, { resolve, reject });
			session.link.send(makeFrame(reqId));
		});
	}

	/** 通过出站 Link 打开远程对象活引用并搭建增量状态同步槽。 */
	async function openRemoteReference<C extends RemoteContract>(
		contract: C,
		params: Record<string, unknown>,
	): Promise<RemoteReference<C>> {
		const session = clientSessions[0];
		if (!session) {
			throw new ChordError("not_found", `未连接到远端宿主，无法获取远程合约：${contract.name}`);
		}

		const reply = await sendClientRequest(session, (reqId) => ({
			type: "open",
			reqId,
			contract: contract.name,
			params,
		}));

		if (reply.type === "call_err") {
			throw new ChordError(reply.code as ChordErrorCode, reply.message);
		}
		if (reply.type !== "open_ok") {
			throw new ChordError("internal", `收到意外的握手响应：${reply.type}`);
		}

		const handleId = reply.handleId;
		const granted = new Set<string>(reply.granted);
		const cells = new Map<string, RemoteStateCell>();
		for (const [memberName, initialVal] of Object.entries(reply.initialState)) {
			cells.set(memberName, createRemoteStateCell(initialVal));
		}
		session.handles.set(handleId, cells);

		let released = false;
		const ref: Record<string, unknown> = {
			granted,
			release(): void {
				if (released) return;
				released = true;
				session.handles.delete(handleId);
				session.link.send({ type: "release", handleId });
			},
		};

		for (const memberName of Object.keys(contract.state)) {
			const cell = cells.get(memberName);
			if (cell !== undefined) {
				ref[memberName] = cell;
			}
		}

		for (const [methodName, methodDef] of Object.entries(contract.methods)) {
			if (isGatedMember(contract, methodName) && !granted.has(methodName)) {
				continue;
			}
			ref[methodName] = async (...callArgs: unknown[]) => {
				if (released) {
					throw new ChordError("released", `远程活引用已释放：${contract.name}`);
				}
				const args = methodDef.args !== undefined ? callArgs[0] : undefined;
				const callReply = await sendClientRequest(session, (reqId) => ({
					type: "call",
					reqId,
					handleId,
					method: methodName,
					args,
				}));
				if (callReply.type === "call_err") {
					throw new ChordError(callReply.code as ChordErrorCode, callReply.message);
				}
				if (callReply.type !== "call_ok") {
					throw new ChordError("internal", `收到意外的调用响应：${callReply.type}`);
				}
				return callReply.result;
			};
		}

		return ref as RemoteReference<C>;
	}

	async function get<C extends LocalContract>(
		contract: C,
		params: ParamsOf<C>,
		ctx: Context,
	): Promise<Reference<C>>;
	async function get<C extends RemoteContract>(
		contract: C,
		params: RemoteParamsOf<C>,
		ctx: Context,
	): Promise<RemoteReference<C>>;
	async function get(
		contract: LocalContract | RemoteContract,
		params: Record<string, unknown>,
		_ctx: Context,
	): Promise<unknown> {
		assertOpen();
		if (contract.kind === "remote") {
			return openRemoteReference(contract, params);
		}
		const instance = acquireInstance(contract, params);
		return createLiveReference(instance);
	}

	return {
		async load(entries, _ctx) {
			assertOpen();
			const registrar: FacetRegistrar<P> = {
				serve(
					contract: LocalContract | RemoteContract,
					factory: (...args: never[]) => unknown,
					serveOptions?: {
						readonly admit: (
							params: Record<string, unknown>,
							principal: P,
						) => Watchable<AdmitDecision>;
					},
				) {
					if (contract.kind === "remote") {
						if (!serveOptions?.admit) {
							throw new ChordError("invalid", `远程合约 ${contract.name} 必须提供 admit 准入回调`);
						}
						remoteRegistrations.set(contract.name, {
							contract,
							paramsValidator: compile(obj(contract.params)),
							admit: serveOptions.admit,
							factory: factory as unknown as RemoteRegistration<P>["factory"],
						});
						return;
					}
					localRegistrations.set(contract.name, {
						contract,
						paramsValidator: compile(obj(contract.params)),
						factory: factory as unknown as LocalRegistration["factory"],
					});
				},
			};
			for (const entry of entries) {
				entry.facet.setup(registrar);
			}

			for (const registration of localRegistrations.values()) {
				if (Object.keys(registration.contract.params).length === 0) {
					acquireInstance(registration.contract, {});
				}
			}
		},

		get,

		accept(link, { principal }, _ctx) {
			assertOpen();
			activeLinks.add(link);
			let nextHandleId = 0;
			const serverHandles = new Map<
				number,
				{
					readonly contract: RemoteContract;
					readonly impl: Record<string, unknown>;
					readonly granted: ReadonlySet<string>;
					readonly methodValidators: Map<string, Validator<unknown>>;
					readonly cleanup: () => void;
				}
			>();

			const unsubscribe = link.onMessage((frame) => {
				if (frame.type === "open") {
					void (async () => {
						try {
							const reg = remoteRegistrations.get(frame.contract);
							if (!reg) {
								throw new ChordError("not_found", `未注册远程合约：${frame.contract}`);
							}
							const parsedParams = reg.paramsValidator.parse(frame.params);
							if (!parsedParams.ok) {
								throw new ChordError(
									"invalid",
									`远程合约 ${frame.contract} 参数不合法：${parsedParams.errors.map((e) => e.message).join("; ")}`,
								);
							}

							const admitted = reg.admit(frame.params, principal).value;
							const granted = expandGrantedTicks(reg.contract, admitted);
							const scope = `${reg.contract.name}@v${reg.contract.version}`;
							const { self, cleanup: cleanupRefs } = createSelfContext(scope, false);
							const impl = reg.factory(frame.params, principal, admitted, self);

							const handleId = ++nextHandleId;
							const initialState: Record<string, JsonValue> = {};
							const watchStops: Array<() => void> = [];

							for (const memberName of Object.keys(reg.contract.state)) {
								if (isGatedMember(reg.contract, memberName) && !granted.has(memberName)) {
									continue;
								}
								const raw = impl[memberName];
								const watchable = (
									typeof raw === "function" ? (raw as () => Watchable<unknown>)() : raw
								) as Watchable<unknown>;
								initialState[memberName] = watchable.value as JsonValue;

								const { context: watchCtx, cancel } = withCancel(BACKGROUND_CONTEXT);
								const wh = await watchable.watch(watchCtx);
								watchStops.push(() => {
									cancel();
									wh.stop();
								});
								wh.start((watchFrame) => {
									if (watchFrame.kind === "value") {
										link.send({
											type: "state_delta",
											handleId,
											member: memberName,
											ops: watchFrame.ops,
										});
									}
								});
							}

							const methodValidators = new Map<string, Validator<unknown>>();
							for (const [methodName, methodDef] of Object.entries(reg.contract.methods)) {
								if (methodDef.args !== undefined) {
									methodValidators.set(methodName, compile(methodDef.args));
								}
							}

							serverHandles.set(handleId, {
								contract: reg.contract,
								impl,
								granted,
								methodValidators,
								cleanup: () => {
									for (const stop of watchStops) stop();
									watchStops.length = 0;
									cleanupRefs();
								},
							});

							link.send({
								type: "open_ok",
								reqId: frame.reqId,
								handleId,
								granted: [...granted],
								initialState,
							});
						} catch (error) {
							const code = isChordError(error) ? error.code : "internal";
							const message = error instanceof Error ? error.message : String(error);
							link.send({ type: "call_err", reqId: frame.reqId, code, message });
						}
					})();
					return;
				}

				if (frame.type === "call") {
					void (async () => {
						try {
							const handle = serverHandles.get(frame.handleId);
							if (!handle) {
								throw new ChordError("released", `远程句柄不存在或已释放：${frame.handleId}`);
							}
							assertRemoteMethodAllowed(handle.contract, handle.granted, frame.method);
							const methodDef = handle.contract.methods[frame.method];
							if (!methodDef) {
								throw new ChordError("not_found", `方法不存在：${frame.method}`);
							}
							const validator = handle.methodValidators.get(frame.method);
							if (validator) {
								const parsed = validator.parse(frame.args);
								if (!parsed.ok) {
									throw new ChordError(
										"invalid",
										`远程方法 ${frame.method} 入参不合法：${parsed.errors.map((e) => e.message).join("; ")}`,
									);
								}
							}
							const fn = handle.impl[frame.method] as (...fnArgs: unknown[]) => Promise<unknown>;
							const result =
								methodDef.args !== undefined
									? await fn(frame.args, BACKGROUND_CONTEXT)
									: await fn(BACKGROUND_CONTEXT);
							link.send({ type: "call_ok", reqId: frame.reqId, result });
						} catch (error) {
							const code = isChordError(error) ? error.code : "internal";
							const message = error instanceof Error ? error.message : String(error);
							link.send({ type: "call_err", reqId: frame.reqId, code, message });
						}
					})();
					return;
				}

				if (frame.type === "release") {
					const handle = serverHandles.get(frame.handleId);
					if (handle) {
						serverHandles.delete(frame.handleId);
						handle.cleanup();
					}
				}
			});

			serverCleanups.add(() => {
				unsubscribe();
				for (const handle of serverHandles.values()) handle.cleanup();
				serverHandles.clear();
			});
		},

		connect(link, _options, _ctx) {
			assertOpen();
			activeLinks.add(link);
			const session: ClientLinkSession = {
				link,
				nextReqId: 0,
				pending: new Map(),
				handles: new Map(),
				unsubscribe: () => {},
			};

			const unsubscribe = link.onMessage((frame) => {
				if (frame.type === "open_ok" || frame.type === "call_ok" || frame.type === "call_err") {
					const waiter = session.pending.get(frame.reqId);
					if (waiter) {
						session.pending.delete(frame.reqId);
						waiter.resolve(frame);
					}
					return;
				}
				if (frame.type === "state_delta") {
					const cell = session.handles.get(frame.handleId)?.get(frame.member);
					cell?._applyOps(frame.ops);
				}
			});

			clientSessions.push({ ...session, unsubscribe });
		},

		async close(_ctx) {
			if (closed) return;
			closed = true;
			for (const cleanup of serverCleanups) cleanup();
			serverCleanups.clear();
			for (const session of clientSessions) {
				session.unsubscribe();
				for (const waiter of session.pending.values()) {
					waiter.reject(new ChordError("closed", "宿主已关闭"));
				}
				session.pending.clear();
				session.handles.clear();
			}
			clientSessions.length = 0;
			for (const link of activeLinks) link.close();
			activeLinks.clear();
			for (const instance of instances.values()) {
				instance.ended = true;
				instance.refCount = 0;
				instance.cleanup();
			}
			instances.clear();
		},
	};
}

export type { MemberDef, MethodDef };
