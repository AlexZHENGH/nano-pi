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
// 匹配 C0 / C1 控制字符与 DEL，防止外部进程传入的载体污染终端显示。
// biome-ignore lint/suspicious/noControlCharactersInRegex: 刻意转义 C0/C1 控制字符以防终端注入
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/** 将字符串中的所有控制字符转义为 `\uXXXX`。 */
function escapeControl(text: string): string {
	return text.replace(
		CONTROL_CHARS,
		(ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/** 保留微秒精度（毫秒小数点后 3 位）。 */
function microseconds(ms: number): number {
	return Math.round(ms * 1000) / 1000;
}

/** 将属性字典格式化为 ` key=jsonValue` 序列。 */
function formatAttributes(attributes?: SpanAttributes): string {
	if (!attributes) return "";
	return Object.entries(attributes)
		.map(([key, value]) => ` ${escapeControl(key)}=${JSON.stringify(value)}`)
		.join("");
}

export function renderTrace(spans: readonly StoredSpan[]): string {
	const byId = new Map(spans.map((span) => [span.id, span]));
	const roots: StoredSpan[] = [];
	const children = new Map<string, StoredSpan[]>();

	// 按 startedMs 升序构树；缺失父节点或父节点不在集合内的 Span 均作为根节点。
	const sorted = [...byId.values()].sort((left, right) => left.startedMs - right.startedMs);
	for (const span of sorted) {
		if (span.parentId === undefined || !byId.has(span.parentId)) {
			roots.push(span);
		} else {
			const siblings = children.get(span.parentId);
			if (siblings) siblings.push(span);
			else children.set(span.parentId, [span]);
		}
	}

	const lines: string[] = [];
	const stack: Array<{ readonly span: StoredSpan; readonly depth: number }> = roots
		.reverse()
		.map((span) => ({ span, depth: 0 }));

	while (stack.length > 0) {
		const current = stack.pop();
		if (!current) break;
		const { span, depth } = current;
		const indent = "  ".repeat(depth);

		let errorSuffix = "";
		if (span.status.status === "error") {
			errorSuffix = " error";
			if (span.status.error) {
				errorSuffix += ` ${escapeControl(span.status.error.name)}: ${escapeControl(span.status.error.message)}`;
			}
		}

		lines.push(
			`${indent}${escapeControl(span.name)}${formatAttributes(span.attributes)} (${microseconds(span.endedMs - span.startedMs)}ms)${errorSuffix}`,
		);
		for (const event of span.events) {
			lines.push(
				`${indent}  · ${escapeControl(event.name)}${formatAttributes(event.attributes)} (+${microseconds(event.timeMs)}ms)`,
			);
		}
		for (const link of span.links) {
			lines.push(
				`${indent}  → link trace ${escapeControl(link.traceId)} span ${escapeControl(link.spanId)}${formatAttributes(link.attributes)}`,
			);
		}

		const descendants = children.get(span.id) ?? [];
		for (let i = descendants.length - 1; i >= 0; i--) {
			stack.push({ span: descendants[i], depth: depth + 1 });
		}
	}

	return lines.join("\n");
}
