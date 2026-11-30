/**
 * 普通 JSON Schema 对象的数据结构，既可以直接 `JSON.stringify` 发给大模型，也可交给 `compile()` 做运行时校验。
 * 与官方 pi-schema 的差异：官方支持 JSON Schema Draft 2020-12 / Draft 7 的全部关键字（如 `$ref`、`oneOf`、`pattern`、`format`）；
 * 这里保留工具参数最常用的核心关键字子集，便于从零手写校验器。
 */
export type JsonSchema = {
	/** 期望的 JSON 基础数据类型；`integer` 要求必须是有限整数。 */
	readonly type?: "string" | "number" | "integer" | "boolean" | "array" | "object";
	/** JSON Schema 常量约束关键字；规范允许任意 JSON 值（含 null/数组/对象），这里只支持原始字面量，便于直接用 `===` 校验。 */
	readonly const?: string | number | boolean;
	/** 给模型和开发者阅读的字段说明，不参与运行时校验。 */
	readonly description?: string;
	/** 仅用于字符串：允许的最短长度（含）。JSON Schema 中数组元素个数用 `minItems`，对象属性个数用 `minProperties`，暂未纳入。 */
	readonly minLength?: number;
	/** 仅用于字符串：允许的最大长度（含）。JSON Schema 中数组元素个数用 `maxItems`，对象属性个数用 `maxProperties`，暂未纳入。 */
	readonly maxLength?: number;
	/** 数字或整数允许的最小值（含）。 */
	readonly minimum?: number;
	/** 数字或整数允许的最大值（含）。 */
	readonly maximum?: number;
	/** 当 `type` 为 `"array"` 时，数组中每个元素必须满足的子 Schema。 */
	readonly items?: JsonSchema;
	/** 当 `type` 为 `"object"` 时，每个已声明属性名对应的子 Schema 映射。 */
	readonly properties?: Readonly<Record<string, JsonSchema>>;
	/** 当 `type` 为 `"object"` 时，必须存在且非 `undefined` 的属性名列表。 */
	readonly required?: readonly string[];
	/** 当 `type` 为 `"object"` 时，是否允许出现 `properties` 之外的额外属性；`obj()` 默认设为 `false`。 */
	readonly additionalProperties?: boolean;
};

/**
 * 单条校验失败记录，用于在校验不通过时精确定位错误位置与原因。
 */
export type ValidationError = {
	/** JSON Pointer 风格的错误路径（根节点为 `""`，对象属性为 `"/sku"`，数组元素为 `"/items/1"`）。 */
	path: string;
	/** 面向开发者或模型的中文错误说明。 */
	message: string;
};

/**
 * 校验结果辨别联合（以 `ok` 字段区分成功与失败）：
 * - `ok: true` 时，`value` 的类型已收窄为目标静态类型 `T`；
 * - `ok: false` 时，`errors` 列出所有不合规的路径与原因。
 */
export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: ValidationError[] };

/**
 * 编译后的 Schema 校验器。
 * 与官方 pi-schema 的差异：官方还提供 `CoercingValidator`（把 `"42"` 自动转为 `42` 等温和类型转换），
 * 这里先实现严格校验器。
 */
export type Validator<T> = {
	/** 对任意未知输入执行运行时校验，并返回收窄后的值或结构化错误列表。 */
	parse(value: unknown): ParseResult<T>;
};
