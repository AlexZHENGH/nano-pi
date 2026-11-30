import type { AssistantMessage } from "../types.ts";

/**
 * 提取消息内容中的文本块，并按指定分隔符拼接。
 * 与官方 pi-ai 的差异：官方还支持从包含图片（ImageContent）、思考（ThinkingContent）和工具调用（ToolCall）
 * 的混合内容块数组中只过滤出 `type === "text"` 的文本块；这里的过滤条件已经提前为后续扩展留好了口子。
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
