import type { SpanAttributes, TelemetryContext, TelemetrySpan } from "nano-pi-telemetry";

/**
 * 用 `nano-pi-telemetry` 的 Span 包装一次持久化运行时异步操作（严格遵守 content-free 原则）。
 *
 * 规则：
 * 1. 若未提供 `telemetry`，直接调用 `fn(undefined)` 返回结果；
 * 2. 若提供了 `telemetry`，调用 `telemetry.startSpan({ name, attributes }, async (span) => ...)`：
 *    - 执行 `const result = await fn(span)`；
 *    - 正常返回前调用 `span.setStatus({ status: "ok" })`；
 *    - 捕获异常时调用 `span.setStatus({ status: "error", error: { name, message } })` 并重新抛出该异常。
 */
export async function traceDurableOperation<T>(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	telemetry: TelemetryContext | undefined,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	name: string,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	attributes: SpanAttributes,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	fn: (span: TelemetrySpan | undefined) => Promise<T>,
): Promise<T> {
	// 未注入 telemetry 时直通执行；注入时开启结构化 Span 并记录 ok / error 状态。
	// TODO: 实现 content-free 的遥测 Span 包装函数
	throw new Error("请先实现 traceDurableOperation() 中的遥测 Span 埋点包装。");
}
