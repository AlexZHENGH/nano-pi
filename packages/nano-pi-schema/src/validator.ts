import type { Static } from "./builders.ts";
import type { JsonSchema, Validator } from "./types.ts";

/**
 * 把一份 JSON Schema 编译成可复用的运行时校验器。
 * 校验通过返回 `{ ok: true, value }`（类型已收窄为 `Static<S>`），
 * 校验失败返回 `{ ok: false, errors }`，每条错误带有 JSON Pointer 路径（如 `"/sku"`、`"/items/1"`）与中文说明。
 * 与官方 pi-schema 的差异：官方在编译阶段把校验规则预编译为闭包树并支持类型强制转换（coerce）；
 * 这里按 JSON Schema 字段递归检查，逻辑直观且覆盖工具调用所需的核心约束。
 * @param schema 由构建器生成或手写的 JSON Schema 对象。
 * @returns 带 `parse(value)` 方法的校验器。
 */
export function compile<S extends JsonSchema>(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	schema: S,
): Validator<Static<S>> {
	// 递归校验 const、type（string/number/integer/boolean/array/object）、minLength/maxLength、
	// minimum/maximum、items、required、properties 和 additionalProperties，并收集带路径的错误。
	// TODO: 实现 JSON Schema 校验器。
	throw new Error("请先在 nano-pi-schema 中完成 compile()。");
}
