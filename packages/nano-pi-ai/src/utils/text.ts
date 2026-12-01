import type { AssistantMessage } from "../types.ts";

/**
 * 提取消息内容中的文本块，并按指定分隔符拼接。
 * 遇到混排了 `TextContent`、`ThinkingContent` 与 `ToolCall` 的内容块数组时，只保留 `type === "text"` 的项并忽略其余块。
 * 与官方 pi-ai 的差异：官方还会从内容块数组中跳过图片（`ImageContent`）。
 * @param content 字符串或内容块数组。
 * @param separator 多个文本块之间的分隔符，默认为换行。
 * @returns 拼接后的纯文本。
 */
export function contentText(
	content: string | readonly AssistantMessage["content"][number][],
	separator = "\n",
): string {
	if (typeof content === "string") return content;
	return content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join(separator);
}
