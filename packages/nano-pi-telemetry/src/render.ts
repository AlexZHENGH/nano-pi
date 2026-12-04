import type { SpanAttributes, StoredSpan } from "./types.ts";

/**
 * 将一组 `StoredSpan` 渲染为按时间线排列的 ASCII 树形森林。
 *
 * 行为要求：
 * 1. 控制字符转义：对 `id`、`name`、属性键、错误名与错误消息中的 C0/C1 控制字符（`[\u0000-\u001f\u007f-\u009f]`）
 *    转义为 `\uXXXX`，避免来自外部进程的载体破坏终端输出；属性值为 `JSON.stringify(value)`；
 * 2. 构树与排序：按 `startedMs` 升序排列；`parentId` 为空或在集合中找不到的 Span 均作为根节点，
 *    其余挂入父 Span 的子节点列表；
 * 3. 每行格式（每层缩进 2 个空格）：
 *    - Span 行：`${indent}${name}${attrs} (${durationMs}ms)`，若 `status === "error"` 追加 ` error` 及可选 ` ${errorName}: ${errorMessage}`；
 *    - 事件行：`${indent}  · ${event.name}${attrs} (+${timeMs}ms)`；
 *    - 链接行：`${indent}  → link trace ${link.traceId} span ${link.spanId}${attrs}`；
 *    其中耗时均通过 `Math.round(ms * 1000) / 1000` 保留微秒精度。
 */
export function renderTrace(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	spans: readonly StoredSpan[],
): string {
	// TODO: 实现控制字符转义、父子森林构建与 Span/事件/链接的缩进渲染。
	let _unusedAttrs: SpanAttributes | undefined;
	void _unusedAttrs;
	throw new Error("尚未实现 renderTrace()");
}
