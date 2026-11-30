/**
 * 逐条解析 Server-Sent Events（SSE）字节流，产出每条 `data:` 行的载荷文本。
 * 遇到 `data: [DONE]` 时立即结束；解码每个字节块时需调用 `decoder.decode(chunk, { stream: true })`
 * 处理被拆在两个 chunk 边界上的 UTF-8 多字节字符（例如中文）。
 * @param body fetch 返回的响应体字节流。
 */
// biome-ignore lint/correctness/useYield: 完成 TODO 后删除这一行
export async function* parseSSE(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
	// 按行缓冲解码后的文本，兼容 \r\n 与跨 chunk 拆包；提取以 "data:" 开头的载荷，遇到 "[DONE]" 结束。
	// TODO: 实现 SSE 字节流解析器。
	throw new Error("请先在 utils/stream-parse.ts 中完成 parseSSE()。");
}

/**
 * 逐行解析 NDJSON（换行分隔 JSON）字节流，产出每一行解析后的 JSON 对象。
 * 同样需调用 `decoder.decode(chunk, { stream: true })` 处理跨块拆包，跳过空行，并在流结束时冲刷缓冲。
 * @param body fetch 返回的响应体字节流。
 */
// biome-ignore lint/correctness/useYield: 完成 TODO 后删除这一行
export async function* parseNDJSON(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	body: ReadableStream<Uint8Array>,
): AsyncGenerator<unknown> {
	// 按换行符切分缓冲文本，跳过空行并用 JSON.parse 解析每一行；流结束时冲刷剩余缓冲。
	// TODO: 实现 NDJSON 字节流解析器。
	throw new Error("请先在 utils/stream-parse.ts 中完成 parseNDJSON()。");
}
