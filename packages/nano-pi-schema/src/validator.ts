import type { Static } from "./builders.ts";
import type { JsonSchema, ValidationError, Validator } from "./types.ts";

/** 判断未知值是否为普通对象（排除 null 和数组）。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 拼接下一层 JSON Pointer 路径（按 RFC 6901 转义 "~" 和 "/"）。 */
function childPath(basePath: string, segment: string | number): string {
	const escaped = String(segment).replace(/~/g, "~0").replace(/\//g, "~1");
	return `${basePath}/${escaped}`;
}

/** 递归校验单个值并把所有不合规项追加到 `errors` 数组。 */
function validateValue(
	schema: JsonSchema,
	value: unknown,
	path: string,
	errors: ValidationError[],
): void {
	// 1. 字面量常量约束（const）：必须与期望值严格全等。
	if (schema.const !== undefined) {
		if (value !== schema.const) {
			errors.push({
				path,
				message: `期望值为 ${JSON.stringify(schema.const)}`,
			});
		}
		return;
	}

	// 2. 按基础类型分派校验逻辑，类型不匹配时直接返回，避免产生连带误报。
	switch (schema.type) {
		case "string": {
			if (typeof value !== "string") {
				errors.push({ path, message: "期望类型为字符串" });
				return;
			}
			if (schema.minLength !== undefined && value.length < schema.minLength) {
				errors.push({
					path,
					message: `字符串长度不能少于 ${schema.minLength}`,
				});
			}
			if (schema.maxLength !== undefined && value.length > schema.maxLength) {
				errors.push({
					path,
					message: `字符串长度不能超过 ${schema.maxLength}`,
				});
			}
			return;
		}

		case "number":
		case "integer": {
			const isValidNumber =
				typeof value === "number" &&
				Number.isFinite(value) &&
				(schema.type === "number" || Number.isInteger(value));
			if (!isValidNumber) {
				errors.push({
					path,
					message: schema.type === "integer" ? "期望类型为整数" : "期望类型为数字",
				});
				return;
			}
			if (schema.minimum !== undefined && value < schema.minimum) {
				errors.push({ path, message: `数值不能小于 ${schema.minimum}` });
			}
			if (schema.maximum !== undefined && value > schema.maximum) {
				errors.push({ path, message: `数值不能大于 ${schema.maximum}` });
			}
			return;
		}

		case "boolean": {
			if (typeof value !== "boolean") {
				errors.push({ path, message: "期望类型为布尔值" });
			}
			return;
		}

		case "array": {
			if (!Array.isArray(value)) {
				errors.push({ path, message: "期望类型为数组" });
				return;
			}
			if (schema.items) {
				for (let index = 0; index < value.length; index++) {
					validateValue(schema.items, value[index], childPath(path, index), errors);
				}
			}
			return;
		}

		case "object": {
			if (!isPlainObject(value)) {
				errors.push({ path, message: "期望类型为对象" });
				return;
			}

			// 3. 检查所有必填属性是否存在且非 undefined。
			for (const requiredKey of schema.required ?? []) {
				if (!Object.hasOwn(value, requiredKey) || value[requiredKey] === undefined) {
					errors.push({
						path: childPath(path, requiredKey),
						message: "缺少必填字段",
					});
				}
			}

			// 4. 逐个校验已声明属性的值；若关闭了 additionalProperties，则拒绝未声明的多余键。
			const properties = schema.properties ?? {};
			for (const [key, propValue] of Object.entries(value)) {
				if (propValue === undefined) continue;
				const propSchema = properties[key];
				if (propSchema) {
					validateValue(propSchema, propValue, childPath(path, key), errors);
				} else if (schema.additionalProperties === false) {
					errors.push({
						path: childPath(path, key),
						message: "不允许出现未声明的额外字段",
					});
				}
			}
			return;
		}

		default:
			return;
	}
}

/**
 * 把一份 JSON Schema 编译成可复用的运行时校验器。
 * 校验通过返回 `{ ok: true, value }`（类型已收窄为 `Static<S>`），
 * 校验失败返回 `{ ok: false, errors }`，每条错误带有 JSON Pointer 路径（如 `"/sku"`、`"/items/1"`）与中文说明。
 * 与官方 pi-schema 的差异：官方在编译阶段把校验规则预编译为闭包树并支持类型强制转换（coerce）；
 * 这里按 JSON Schema 字段递归检查，逻辑直观且覆盖工具调用所需的核心约束。
 * @param schema 由构建器生成或手写的 JSON Schema 对象。
 * @returns 带 `parse(value)` 方法的校验器。
 */
export function compile<S extends JsonSchema>(schema: S): Validator<Static<S>> {
	return {
		parse(value: unknown) {
			const errors: ValidationError[] = [];
			validateValue(schema, value, "", errors);
			if (errors.length > 0) {
				return { ok: false, errors };
			}
			return { ok: true, value: value as Static<S> };
		},
	};
}
