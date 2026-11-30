import type { JsonSchema } from "./types.ts";

/**
 * 仅在编译期存在的“幽灵类型标签”（unique symbol），运行时不会向对象写入任何属性。
 * 作用：让普通 JSON Schema 对象额外记住“通过它校验后的 TypeScript 类型是什么”。
 */
declare const STATIC: unique symbol;

/** 仅在编译期存在的标记，用来区分 `obj()` 中哪些属性经过了 `opt()` 包装。 */
declare const OPTIONAL_TYPE: unique symbol;

/**
 * 运行时用的 Symbol 标记，用来在 `obj()` 构造 `required` 数组时识别 `opt()` 字段。
 * 为什么用 Symbol 而不是普通字符串属性：JSON.stringify() 会自动忽略 Symbol 键，
 * 这样序列化发给大模型的 JSON Schema 里不会多出任何非标准字段。
 */
export const OPTIONAL_MARK = Symbol("nano-pi-schema.optional");

/**
 * 带静态类型标签的 JSON Schema。
 * 交叉类型 `JsonSchema & { readonly [STATIC]?: T }` 表示：运行时它是普通 `JsonSchema`，
 * 编译期额外携带 `T` 供 `Static<S>` 提取。
 */
export type Schema<T = unknown> = JsonSchema & {
	readonly [STATIC]?: T;
};

/** 经过 `opt()` 包装的可选属性 Schema，同时在编译期打上 `OPTIONAL_TYPE` 标签。 */
export type OptionalSchema<T> = Schema<T> & {
	readonly [OPTIONAL_TYPE]: true;
};

/**
 * 条件类型：从任意构建器返回的 Schema 中提取它对应的 TypeScript 类型。
 * 原理拆解：`S extends { readonly [STATIC]?: infer T }` 匹配幽灵标签并把 `T` 抽出来；
 * 如果传入的只是普通无标签对象，则退回 `unknown`。
 * 展开示例：`Static<ReturnType<typeof str>>` → `string`；
 * `Static<typeof StockArgs>`（其中 `StockArgs = obj({ sku: str() })`）→ `{ sku: string }`。
 * 与官方 pi-schema 的差异：官方的 `Static<S>` 还兼容第三方 TypeBox schema，这里只处理本包构建器。
 */
export type Static<S> = S extends { readonly [STATIC]?: infer T }
	? unknown extends T
		? unknown
		: T
	: unknown;

/** `obj()` 的属性字典约束：每个键对应一个 Schema。 */
export type Properties = Readonly<Record<string, Schema>>;

/**
 * 从对象属性字典中筛选出“经过 `opt()` 包装的键名”联合类型。
 * 原理拆解：映射类型遍历 `P` 的每个键 `K`，若 `P[K]` 带有 `OPTIONAL_TYPE` 则保留键名 `K`，否则为 `never`；
 * 最后用 `[keyof P]` 取值合并成联合。
 */
type OptionalKeys<P extends Properties> = {
	[K in keyof P]: P[K] extends { readonly [OPTIONAL_TYPE]: true } ? K : never;
}[keyof P];

/** 从对象属性字典中排除可选键，剩下的就是必填键名联合。 */
type RequiredKeys<P extends Properties> = Exclude<keyof P, OptionalKeys<P>>;

/** 辅助展开类型：把交叉类型 `{ a: string } & { b?: number }` 拍平为更易读的 `{ a: string; b?: number }`。 */
type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * 把 `obj(properties)` 的属性字典推导出对应的 TypeScript 对象类型：
 * 必填键生成普通属性 `K: Static<P[K]>`，可选键生成带 `?` 的属性 `K?: Static<P[K]>`。
 */
export type StaticObject<P extends Properties> = Simplify<
	{ [K in RequiredKeys<P>]: Static<P[K]> } & {
		[K in OptionalKeys<P>]?: Static<P[K]>;
	}
>;

/** 构建器通用的文档注释选项。 */
export type Annotations = {
	readonly description?: string;
};

/** 字符串构建器选项：支持描述和最小/最大长度限制。 */
export type StringOptions = Annotations & {
	readonly minLength?: number;
	readonly maxLength?: number;
};

/** 数值构建器选项：支持描述和最小/最大值限制。 */
export type NumberOptions = Annotations & {
	readonly minimum?: number;
	readonly maximum?: number;
};

/** 对象构建器选项：默认 `additionalProperties` 为 `false`，拒绝模型臆造的多余字段。 */
export type ObjectOptions = Annotations & {
	readonly additionalProperties?: boolean;
};

/** 生成字符串 JSON Schema，静态类型为 `string`。 */
export function str(options: StringOptions = {}): Schema<string> {
	return { type: "string", ...options };
}

/** 生成数字 JSON Schema，静态类型为 `number`。 */
export function num(options: NumberOptions = {}): Schema<number> {
	return { type: "number", ...options };
}

/** 生成整数 JSON Schema，静态类型为 `number`。 */
export function int(options: NumberOptions = {}): Schema<number> {
	return { type: "integer", ...options };
}

/** 生成布尔值 JSON Schema，静态类型为 `boolean`。 */
export function bool(options: Annotations = {}): Schema<boolean> {
	return { type: "boolean", ...options };
}

/**
 * 生成字面量常量 JSON Schema（如 `lit("asc")`），静态类型为精确字面量 `T`。
 * 泛型参数前的 `const` 修饰符避免把 `"asc"` 拓宽成普通 `string`。
 */
export function lit<const T extends string | number | boolean>(
	value: T,
	options: Annotations = {},
): Schema<T> {
	return { const: value, ...options };
}

/** 生成数组 JSON Schema，元素类型由传入的 `item` Schema 自动推导。 */
export function arr<S extends Schema>(item: S, options: Annotations = {}): Schema<Static<S>[]> {
	return { type: "array", items: item, ...options };
}

/**
 * 标记对象中的可选字段。
 * 运行时克隆一份对象并挂上不可被 `JSON.stringify` 序列化的 `OPTIONAL_MARK`，供 `obj()` 生成 `required` 时跳过。
 */
export function opt<S extends Schema>(schema: S): OptionalSchema<Static<S>> {
	return Object.assign({}, schema, {
		[OPTIONAL_MARK]: true,
	}) as unknown as OptionalSchema<Static<S>>;
}

/**
 * 判断某个属性 Schema 是否经过了 `opt()` 标记。
 * 供 `obj()` 实现筛选 `required` 字段时调用。
 */
export function isOptionalSchema(schema: JsonSchema): boolean {
	return Boolean((schema as Record<symbol, unknown>)[OPTIONAL_MARK]);
}

/**
 * 生成对象 JSON Schema，并自动推导必填与可选属性对应的 TypeScript 对象类型。
 * 未经过 `opt()` 标记的键会自动收入 `required` 数组；`additionalProperties` 默认为 `false`。
 * @param properties 属性名到子 Schema 的映射对象。
 * @param options 可选的描述和 `additionalProperties` 开关。
 * @returns 带 `StaticObject<P>` 静态类型的对象 JSON Schema。
 */
export function obj<P extends Properties>(
	properties: P,
	options: ObjectOptions = {},
): Schema<StaticObject<P>> {
	// 1. 筛选出未经过 opt() 标记的属性键作为 JSON Schema 的 required 列表。
	const required: string[] = [];
	for (const [key, propSchema] of Object.entries(properties)) {
		if (!isOptionalSchema(propSchema)) {
			required.push(key);
		}
	}

	// 2. 组装标准对象 JSON Schema；additionalProperties 默认关闭以拦截多余字段。
	const result: Record<string, unknown> = {
		type: "object",
		...(options.description !== undefined ? { description: options.description } : {}),
		properties,
		...(required.length > 0 ? { required } : {}),
		additionalProperties: options.additionalProperties ?? false,
	};

	return result as Schema<StaticObject<P>>;
}
