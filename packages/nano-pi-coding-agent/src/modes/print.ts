import type { Writable } from "node:stream";
import type { AgentSession } from "../core/session.ts";

/** 无头 `print` 模式的运行选项。 */
export type PrintModeOptions = {
	/** 输出格式：`"text"` 输出最终助手回复文本；`"json"` 逐行输出全部 `AgentEvent` NDJSON 帧。 */
	mode: "text" | "json";
	/** 要发送给会话的单次用户提示词。 */
	prompt: string;
	/** 输出流（默认 `process.stdout`，测试时可注入内存流）。 */
	output?: Writable;
};

/**
 * 以非交互 `print` 模式运行单次编程任务：
 * 1. 先调用 `await session.bindExtensions()`（不传 `uiContext`，使 `ctx.hasUI === false`）；
 * 2. 若 `options.mode === "json"`，订阅 `session.subscribe()` 把每条 `AgentEvent` 序列化为单行 JSON 写入 `output`；
 * 3. 调用 `await session.prompt(options.prompt)`；
 * 4. 若 `options.mode === "text"`，读取 `session.getLastAssistantText()` 写入 `output`（末尾补换行）；
 * 5. 在 `finally` 中取消事件订阅。
 */
export async function runPrintMode(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	session: AgentSession,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	options: PrintModeOptions,
): Promise<void> {
	// TODO: 实现无头 print 模式的 text 与 json 两种输出
	throw new Error("TODO: 尚未实现 runPrintMode()");
}
