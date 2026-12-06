import type { Schema } from "nano-pi-schema";
import type {
	AnyTask,
	AnyToolRegistration,
	Extension,
	HookRegistration,
	HooksOf,
	PromptSection,
	ToolRegistration,
} from "./types.ts";

/**
 * 声明式定义一个带参数静态类型推导的工具。
 *
 * 运行时是零开销的恒等函数；编译期由 `parameters` 推导 `TParameters`，
 * 自动将 `execute(args, api, signal)` 中的 `args` 收窄为 `Static<TParameters>`。
 */
export function defineTool<TParameters extends Schema, TDetails = unknown>(
	tool: ToolRegistration<TParameters, TDetails>,
): ToolRegistration<TParameters, TDetails> {
	return tool;
}

/**
 * 声明式定义一个可复用的 `Harness` 扩展。
 *
 * 工具（`tools`）、系统提示段落（`sections`）、任务钩子（`hooks`）与自定义任务（`tasks`）
 * 全部以纯数据对象声明，再通过 `registry.install(extension)` 统一装配。
 */
export function defineExtension<Tool extends AnyToolRegistration = AnyToolRegistration>(
	extension: Extension<Tool>,
): Extension<Tool> {
	return extension;
}

/**
 * 定义一段可动态渲染的系统提示词段落。
 *
 * 默认 `tag` 为 `true`，输出 `<key>\n...\n</key>`；传入 `{ tag: false }` 时不加标签包裹。
 */
export function section(
	key: string,
	render: PromptSection["render"],
	options?: { readonly tag?: boolean },
): PromptSection {
	return options?.tag === undefined ? { key, render } : { key, render, tag: options.tag };
}

/**
 * 为指定持久化任务挂载类型安全的生命周期钩子。
 *
 * `handlers` 的类型由 `Partial<HooksOf<K>>` 根据传入的 `task` 自动推导，
 * 例如 `hook(ToolTask, { beforeTool })` 或 `hook(CompactionTask, { beforeCompact })`。
 */
export function hook<K extends AnyTask>(task: K, handlers: Partial<HooksOf<K>>): HookRegistration {
	return { task: task.kind, handlers };
}
