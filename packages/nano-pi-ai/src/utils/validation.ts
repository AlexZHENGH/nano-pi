import { compile, type Validator } from "nano-pi-schema";
import type { Tool, ToolCall } from "../types.ts";

/**
 * 以工具的 JSON Schema 对象引用为键缓存编译后的校验器：
 * 工具定义通常长期存活，同一工具多次调用时无需重复 `compile()`；
 * 使用 `WeakMap` 确保工具被回收时对应缓存自动释放，不会造成内存泄漏。
 */
const validatorCache = new WeakMap<object, Validator<unknown>>();

/** 获取或按需编译并缓存指定 schema 对应的校验器。 */
function getValidator(schema: Tool["parameters"]): Validator<unknown> {
	const cached = validatorCache.get(schema);
	if (cached) {
		return cached;
	}
	const validator = compile(schema);
	validatorCache.set(schema, validator);
	return validator;
}

/**
 * 按工具列表中同名工具的 JSON Schema 校验模型传回的工具调用参数。
 *
 * 与官方 pi-ai 的差异：官方同样用 `WeakMap` 缓存校验器并在校验前用 `structuredClone` 深拷贝参数，
 * 额外支持宽松类型转换（`coerce: true`）、悬空 `$ref` 兜底与 `argumentsError` 透传；
 * 本实现保留核心缓存、深拷贝隔离与可读的字段错误路径，方便与第 2 章官方示例直接对照。
 *
 * @param tools 当前上下文中声明的可用工具列表。
 * @param toolCall 模型返回的单次工具调用。
 * @returns 校验通过后的参数对象副本。
 * @throws 当工具不存在或参数不符合 schema 时抛出包含字段路径的 `Error`。
 */
export function validateToolCall(
	tools: Tool[],
	toolCall: ToolCall,
	// biome-ignore lint/suspicious/noExplicitAny: 与官方 pi-ai 保持一致，便于调用方按具体工具类型接收返回值
): any {
	// 1. 按 toolCall.name 在 tools 中查找工具定义；找不到时抛出 Error。
	const tool = tools.find((item) => item.name === toolCall.name);
	if (!tool) {
		throw new Error(`未找到名为 "${toolCall.name}" 的工具。`);
	}

	// 2. 用 getValidator(tool.parameters).parse(structuredClone(toolCall.arguments)) 校验参数深拷贝，
	//    防止后续工具执行原地修改参数对象而污染会话历史里的 toolCall。
	const result = getValidator(tool.parameters).parse(structuredClone(toolCall.arguments));

	// 3. 若 parse() 失败，把每条错误格式化为 "<路径>: <原因>"（路径为空时用 "root"），拼入错误信息后抛出。
	if (!result.ok) {
		const details = result.errors
			.map((err) => `  - ${err.path || "root"}: ${err.message}`)
			.join("\n");
		throw new Error(`工具 "${toolCall.name}" 参数校验失败：\n${details}`);
	}

	// 4. 校验通过时返回 result.value。
	return result.value;
}
