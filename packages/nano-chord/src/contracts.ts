import {
	type Annotations,
	bool as baseBool,
	int as baseInt,
	num as baseNum,
	str as baseStr,
	type NumberOptions,
	type Properties,
	type Schema,
	type Static,
	type StaticObject,
	type StringOptions,
} from "nano-pi-schema";
import type { Context } from "./context.ts";
import type { Watchable } from "./state.ts";

/** 仅在编译期存在的标记，用于识别带 `default` 选项的列 Schema。 */
declare const DEFAULT_MARK: unique symbol;

/**
 * 带有默认值的 Schema：写入表（`tx.put`）时该列可省略，查询读出时仍为必填类型 `T`。
 *
 * 教学说明：在 `nano-chord` 内部对基础 Schema 构建器做薄包装以支持 `{ default }`，
 * 无需回改第 3 章已定稿的 `nano-pi-schema`。
 */
export type DefaultedSchema<T> = Schema<T> & {
	readonly default: T;
	readonly [DEFAULT_MARK]: true;
};

/** 生成字符串 Schema，可选指定表列默认值。 */
export function str(options: StringOptions & { readonly default: string }): DefaultedSchema<string>;
export function str(options?: StringOptions): Schema<string>;
export function str(options?: StringOptions & { readonly default?: string }): Schema<string> {
	return baseStr(options) as Schema<string>;
}

/** 生成浮点数 Schema，可选指定表列默认值。 */
export function num(options: NumberOptions & { readonly default: number }): DefaultedSchema<number>;
export function num(options?: NumberOptions): Schema<number>;
export function num(options?: NumberOptions & { readonly default?: number }): Schema<number> {
	return baseNum(options) as Schema<number>;
}

/** 生成整数 Schema，可选指定表列默认值。 */
export function int(options: NumberOptions & { readonly default: number }): DefaultedSchema<number>;
export function int(options?: NumberOptions): Schema<number>;
export function int(options?: NumberOptions & { readonly default?: number }): Schema<number> {
	return baseInt(options) as Schema<number>;
}

/** 生成布尔值 Schema，可选指定表列默认值。 */
export function bool(
	options: Annotations & { readonly default: boolean },
): DefaultedSchema<boolean>;
export function bool(options?: Annotations): Schema<boolean>;
export function bool(options?: Annotations & { readonly default?: boolean }): Schema<boolean> {
	return baseBool(options) as Schema<boolean>;
}

/**
 * 合约中一个异步方法的声明描述符。
 *
 * `args` 与 `result` 均保存运行时 JSON Schema，供宿主在调用边界校验参数；
 * 若省略 `args` 表示无参方法，省略 `result` 表示返回 `null`。
 */
export type MethodDef<
	TArgs extends Schema | undefined = Schema | undefined,
	TResult extends Schema | undefined = Schema | undefined,
> = {
	readonly kind: "method";
	readonly args: TArgs;
	readonly result: TResult;
};

/**
 * 合约成员定义：要么是一个状态 Schema（如 `str()`），要么是一个 `method()` 描述符。
 */
export type MemberDef = Schema | MethodDef;

/**
 * 本地对象合约（不跨进程链接）。
 *
 * 与官方 `@earendil-works/chord` 相比，类型结构保持一致（`name`、`version`、`params`、`members`），
 * 供 `defineFacet()` 与 `host.get()` 在编译期推导精确的方法与状态类型，在运行期执行 Schema 校验。
 */
export type LocalContract<
	TParams extends Properties = Properties,
	TMembers extends Record<string, MemberDef> = Record<string, MemberDef>,
> = {
	readonly kind: "local";
	readonly name: string;
	readonly version: number;
	readonly params: TParams;
	readonly members: TMembers;
};

/**
 * 从合约 `C` 推导出其寻址参数 `params` 的 TypeScript 对象类型。
 *
 * 推导示例：若合约声明 `params: { language: str() }`，则 `ParamsOf<typeof Greeter>` 展开为
 * `{ language: string }`；若 `params: {}`，则展开为 `{}`。
 */
export type ParamsOf<C extends LocalContract> = C extends LocalContract<
	infer P,
	Record<string, MemberDef>
>
	? StaticObject<P>
	: never;

/**
 * 将单个方法描述符 `M` 推导为对应的异步函数签名。
 *
 * 推导示例：
 * - `method(obj({ name: str() }), str())` → `(args: { name: string }, ctx: Context) => Promise<string>`
 * - `method()` → `(ctx: Context) => Promise<null>`
 */
export type MethodFn<M extends MethodDef> = M extends MethodDef<infer TArgs, infer TResult>
	? TArgs extends Schema
		? (
				args: Static<TArgs>,
				ctx: Context,
			) => Promise<TResult extends Schema ? Static<TResult> : null>
		: (ctx: Context) => Promise<TResult extends Schema ? Static<TResult> : null>
	: never;

/**
 * 工厂函数需要返回的对象实现形状（状态成员为 `Watchable<T>`，方法成员为异步函数）。
 *
 * 推导示例：对 `Greeter`，`ImplOf<typeof Greeter>` 展开为：
 * `{ language: Watchable<string>; greet: (args: { name: string }, ctx: Context) => Promise<string> }`。
 */
export type ImplOf<C extends LocalContract> = C extends LocalContract<Properties, infer M>
	? {
			[K in keyof M]: M[K] extends MethodDef
				? MethodFn<M[K]>
				: M[K] extends Schema
					? Watchable<Static<M[K]>>
					: never;
		}
	: never;

/**
 * 调用方通过 `host.get()` 拿到的活引用类型。
 *
 * 在对象实现成员（`ImplOf<C>`）之上额外附带 `release()`，用于显式归还引用并驱动引用计数回收。
 */
export type Reference<C extends LocalContract> = ImplOf<C> & {
	/** 释放当前活引用；当该实例的最后一个引用释放后，宿主立即回收对应实例。 */
	release(): void;
};

/** 判断成员定义是否为 `MethodDef`。 */
export function isMethodDef(member: MemberDef): member is MethodDef {
	return (
		typeof member === "object" && member !== null && "kind" in member && member.kind === "method"
	);
}

/**
 * 声明合约中的异步方法。
 *
 * 支持三种常见写法：`method()`、`method(argsSchema)`、`method(argsSchema, resultSchema)`。
 */
export function method(): MethodDef<undefined, undefined>;
export function method<TArgs extends Schema>(args: TArgs): MethodDef<TArgs, undefined>;
export function method<TArgs extends Schema, TResult extends Schema>(
	args: TArgs,
	result: TResult,
): MethodDef<TArgs, TResult>;
export function method<
	TArgs extends Schema | undefined = undefined,
	TResult extends Schema | undefined = undefined,
>(args?: TArgs, result?: TResult): MethodDef<TArgs, TResult> {
	return {
		kind: "method",
		args: args as TArgs,
		result: result as TResult,
	};
}

/** 宿主类型地址，用于在远程合约中声明对象归属于哪一类宿主。 */
export type HostAddress = {
	readonly kind: "host-address";
	readonly hostKind: string;
};

/** 宿主类型工厂：调用后返回对应的 `HostAddress`。 */
export type HostKindFactory = (() => HostAddress) & {
	readonly hostKind: string;
};

/** 声明一种宿主类型（例如 `const Server = hostKind("server")`）。 */
export function hostKind(name: string): HostKindFactory {
	const factory = (): HostAddress => ({ kind: "host-address", hostKind: name });
	factory.hostKind = name;
	return factory;
}

/** 远程合约的单个权限标签（tick）定义：`gives` 列出该标签解锁的状态或方法名。 */
export type TickDef<TMemberName extends string = string> = {
	readonly gives: readonly TMemberName[];
};

/** 远程合约 `admit` 准入回调返回的决策结果。 */
export type AdmitDecision<TTickName extends string = string> = {
	readonly allowed: boolean;
	readonly granted: readonly TTickName[];
};

/** 允许准入当前调用方，并授予指定的一组权限标签（`granted`）。 */
export function allow<const TTickName extends string = string>(
	options: { readonly granted?: readonly TTickName[] } = {},
): AdmitDecision<TTickName> {
	return {
		allowed: true,
		granted: options.granted ?? [],
	};
}

/**
 * 跨进程/跨宿主远程对象合约。
 *
 * 与 `LocalContract` 的区别：显式拆分 `state` 与 `methods`，绑定目标 `hostAddress`，
 * 并通过 `ticks` 声明哪些成员受权限标签保护。
 */
export type RemoteContract<
	TParams extends Properties = Properties,
	TState extends Record<string, Schema> = Record<string, Schema>,
	TMethods extends Record<string, MethodDef> = Record<string, MethodDef>,
	TTicks extends Record<string, TickDef> = Record<string, TickDef>,
> = {
	readonly kind: "remote";
	readonly name: string;
	readonly version: number;
	readonly params: TParams;
	hostAddress(params: StaticObject<TParams>): HostAddress;
	readonly state: TState;
	readonly methods: TMethods;
	readonly ticks: TTicks;
};

/** 提取远程合约中所有受 `ticks` 保护的成员名联合类型。 */
type GatedMembersOf<TTicks extends Record<string, TickDef>> = TTicks[keyof TTicks]["gives"][number];

/** 从远程合约推导出 `params` 类型。 */
export type RemoteParamsOf<C extends RemoteContract> = C extends RemoteContract<
	infer P,
	Record<string, Schema>,
	Record<string, MethodDef>,
	Record<string, TickDef>
>
	? StaticObject<P>
	: never;

/**
 * 远程对象工厂需要返回的实现形状。
 *
 * 受 `ticks` 保护的状态成员支持返回惰性函数 `() => Watchable<T>`，仅在授予对应权限时才求值。
 */
export type RemoteImplOf<C extends RemoteContract> = C extends RemoteContract<
	Properties,
	infer TState,
	infer TMethods,
	infer TTicks
>
	? {
			[K in keyof TState]: K extends GatedMembersOf<TTicks>
				? Watchable<Static<TState[K]>> | (() => Watchable<Static<TState[K]>>)
				: Watchable<Static<TState[K]>>;
		} & {
			[K in keyof TMethods]: MethodFn<TMethods[K]>;
		}
	: never;

/**
 * 客户端通过 `host.get(RemoteContract, ...)` 拿到的远程活引用类型。
 *
 * 未受 `ticks` 保护的成员始终存在；受保护成员的类型为可选（未授权时运行时为 `undefined`），
 * 同时额外附带只读的 `granted` 权限集合与 `release()`。
 */
export type RemoteReference<C extends RemoteContract> = C extends RemoteContract<
	Properties,
	infer TState,
	infer TMethods,
	infer TTicks
>
	? {
			readonly [K in Exclude<keyof TState, GatedMembersOf<TTicks>>]: Watchable<Static<TState[K]>>;
		} & {
			readonly [K in Extract<keyof TState, GatedMembersOf<TTicks>>]?: Watchable<Static<TState[K]>>;
		} & {
			readonly [K in Exclude<keyof TMethods, GatedMembersOf<TTicks>>]: MethodFn<TMethods[K]>;
		} & {
			readonly [K in Extract<keyof TMethods, GatedMembersOf<TTicks>>]?: MethodFn<TMethods[K]>;
		} & {
			/** 本次准入最终授予的所有权限名（包含 tick 名与其解锁的成员名）。 */
			readonly granted: ReadonlySet<string>;
			/** 释放远程活引用，退订状态同步并通知服务端释放对应视图。 */
			release(): void;
		}
	: never;

/**
 * 声明一个跨宿主远程对象合约。
 */
export function remote<
	TParams extends Properties,
	TState extends Record<string, Schema>,
	TMethods extends Record<string, MethodDef>,
	const TTicks extends Record<
		string,
		TickDef<(keyof TState & string) | (keyof TMethods & string)>
	> = Record<never, TickDef<never>>,
>(
	name: string,
	spec: {
		version: number;
		params: TParams;
		hostAddress: (params: StaticObject<TParams>) => HostAddress;
		state: TState;
		methods: TMethods;
		ticks?: TTicks;
	},
): RemoteContract<TParams, TState, TMethods, TTicks> {
	return {
		kind: "remote",
		name,
		version: spec.version,
		params: spec.params,
		hostAddress: spec.hostAddress,
		state: spec.state,
		methods: spec.methods,
		ticks: (spec.ticks ?? {}) as TTicks,
	};
}

/**
 * 声明一个本地对象合约。
 *
 * 当 `params` 为空对象 `{}` 时，该合约为宿主级单例，会在 `host.load()` 期间立即激活；
 * 当 `params` 非空时，宿主按不同参数值按需激活并复用实例。
 */
export function local<TParams extends Properties, TMembers extends Record<string, MemberDef>>(
	name: string,
	spec: {
		version: number;
		params: TParams;
		members: TMembers;
	},
): LocalContract<TParams, TMembers> {
	return {
		kind: "local",
		name,
		version: spec.version,
		params: spec.params,
		members: spec.members,
	};
}
