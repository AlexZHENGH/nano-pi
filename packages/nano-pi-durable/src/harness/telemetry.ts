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
	telemetry: TelemetryContext | undefined,
	name: string,
	attributes: SpanAttributes,
	fn: (span: TelemetrySpan | undefined) => Promise<T>,
): Promise<T> {
	// 未注入 telemetry 时直通执行；注入时开启结构化 Span 并记录 ok / error 状态。
	if (!telemetry) {
		return await fn(undefined);
	}

	return await telemetry.startSpan({ name, attributes }, async (span) => {
		try {
			const result = await fn(span);
			span.setStatus({ status: "ok" });
			return result;
		} catch (error) {
			const errName = error instanceof Error ? error.name : "Error";
			const errMessage = error instanceof Error ? error.message : String(error);
			span.setStatus({
				status: "error",
				error: { name: errName, message: errMessage },
			});
			throw error;
		}
	});
}
