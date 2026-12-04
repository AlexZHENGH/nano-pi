import { compile, obj, type Validator } from "nano-pi-schema";
import type { Context } from "./context.ts";
import {
	type ImplOf,
	isMethodDef,
	type LocalContract,
	type MemberDef,
	type MethodDef,
	type ParamsOf,
	type Reference,
} from "./contracts.ts";
import { ChordError } from "./errors.ts";

/**
 * 对象工厂内部可用的上下文句柄。
 *
 * 11.1 阶段预留为空结构，11.3–11.5 会陆续挂载 `document()`、`derive()`、`tx()`、`table()` 与 `job()`。
 */
export type SelfContext = Record<string, never>;

/** 切面注册阶段提供给 `defineFacet()` 回调的宿主注册器。 */
export type FacetRegistrar = {
	/** 为指定本地合约注册对象工厂。 */
	serve<C extends LocalContract>(
		contract: C,
		factory: (params: ParamsOf<C>, self: SelfContext) => ImplOf<C>,
	): void;
};

/** 插件面向单个宿主提供的切面声明。 */
export type Facet = {
	readonly kind: "facet";
	readonly setup: (registrar: FacetRegistrar) => void;
};

/** 宿主构造选项。 */
export type HostOptions = {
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
	readonly factory: (params: Record<string, unknown>, self: SelfContext) => Record<string, unknown>;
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
export function defineFacet(setup: (registrar: FacetRegistrar) => void): Facet {
	return { kind: "facet", setup };
}

/**
 * 创建一个纯内存的对象运行时宿主。
 *
 * `createHost()` 不会启动子进程或网络监听，仅在当前 JavaScript 进程内存中管理对象生命周期。
 */
export function createHost(_options: HostOptions = {}): Host {
	const registrations = new Map<string, Registration>();
	const instances = new Map<string, ManagedInstance>();
	let closed = false;

	/** 确认宿主尚未关闭，否则抛出 `ChordError("closed")`。 */
	function assertOpen(): void {
		if (closed) {
			throw new ChordError("closed", "宿主已关闭，无法继续操作");
		}
	}

	/**
	 * 获取或按需激活 `(contract, params)` 对应的受管实例，并将引用计数加 1。
	 */
	function acquireInstance(
		contract: LocalContract,
		params: Record<string, unknown>,
	): ManagedInstance {
		// 1. 从 `registrations` 查找已注册的工厂（未找到则抛出 `ChordError("not_found", ...)`）；
		const registration = registrations.get(contract.name);
		if (!registration) {
			throw new ChordError("not_found", `未注册合约：${contract.name}`);
		}

		// 2. 用 `registration.paramsValidator.parse(params)` 校验寻址参数（失败抛出 `ChordError("invalid", ..., "schema")`）；
		const parsedParams = registration.paramsValidator.parse(params);
		if (!parsedParams.ok) {
			throw new ChordError(
				"invalid",
				`合约 ${contract.name} 参数不合法：${parsedParams.errors.map((e) => e.message).join("; ")}`,
				"schema",
			);
		}

		// 3. 用 `buildInstanceKey(contract, params)` 在 `instances` 中查找：
		//    - 若已存在且未结束，递增 `refCount` 后直接返回；
		//    - 若不存在，调用 `registration.factory(params, {})` 创建实现对象，
		//      为合约中每个带 `args` Schema 的方法预编译 `compile(member.args)` 校验器，
		//      以 `refCount: 1` 存入 `instances` 并返回。
		const key = buildInstanceKey(contract, params);
		const existing = instances.get(key);
		if (existing && !existing.ended) {
			existing.refCount += 1;
			return existing;
		}

		const impl = registration.factory(params, {});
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

	/**
	 * 为受管实例包装一份活引用代理：
	 * - 读取状态成员 `.value` 前检查是否已释放或实例已结束，否则抛出 `ChordError("released")`；
	 * - 调用方法前先检查释放状态，再按 `methodValidators` 校验入参（不合法抛出 `ChordError("invalid")`）；
	 * - `release()` 幂等执行：仅首次调用递减 `instance.refCount`，计数归零时标记 `ended = true` 并从 `instances` 删除。
	 */
	function createLiveReference<C extends LocalContract>(instance: ManagedInstance): Reference<C> {
		let released = false;

		function assertAlive(): void {
			if (released || instance.ended) {
				throw new ChordError("released", `活引用已释放，无法继续访问 ${instance.contract.name}`);
			}
		}

		const ref: Record<string, unknown> = {
			release(): void {
				if (released) return;
				released = true;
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
				const watchable = instance.impl[memberName] as {
					readonly value: unknown;
				};
				ref[memberName] = {
					get value(): unknown {
						assertAlive();
						return watchable.value;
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
			const registrar: FacetRegistrar = {
				serve(contract, factory) {
					registrations.set(contract.name, {
						contract,
						paramsValidator: compile(obj(contract.params)),
						factory: factory as unknown as (
							params: Record<string, unknown>,
							self: SelfContext,
						) => Record<string, unknown>,
					});
				},
			};
			for (const entry of entries) {
				entry.facet.setup(registrar);
			}

			// 2. 遍历 `registrations`，对所有 `Object.keys(reg.contract.params).length === 0` 的空参数合约，
			//    立即调用 `acquireInstance(reg.contract, {})` 激活宿主级单例（并保留 1 个宿主级引用直到 `close()`）。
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
			// 标记宿主已关闭，将所有存活实例标记 `ended = true` 并清空 `instances`。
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
export type { MemberDef, MethodDef };
