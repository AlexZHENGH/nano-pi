/**
 * 按行解码字节流：
 * - 每次收到 chunk 时调用 `decoder.decode(value, { stream: true })`，把被拆在两个 chunk 边界上的 UTF-8 多字节字符（如中文）暂存在解码器内部；
 * - 用字符串 `buffer` 攒齐遇到 `\n` 的完整行并逐行 `yield`，兼容 Windows 的 `\r\n`；
 * - 流结束后调用无参 `decoder.decode()` 冲刷解码器内部残余字节与最后一行。
 */
async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	try {
		while (true) {
			// 1. 从网络字节流拉取下一个 Uint8Array 分片，done 为 true 时退出循环。
			const { value, done } = await reader.read();
			if (done) break;

			// 2. 用 { stream: true } 增量解码，防止多字节字符在 chunk 边界被解成乱码。
			buffer += decoder.decode(value, { stream: true });

			// 3. 把 buffer 中所有已收齐的完整行逐条产出，未遇到换行的残余片段留在 buffer 等下一个分片。
			let newlineIndex = buffer.indexOf("\n");
			while (newlineIndex !== -1) {
				yield buffer.slice(0, newlineIndex).replace(/\r$/, "");
				buffer = buffer.slice(newlineIndex + 1);
				newlineIndex = buffer.indexOf("\n");
			}
		}

		// 4. 流结束后冲刷解码器残余字节，并产出未以换行符结尾的最后一行。
		buffer += decoder.decode();
		if (buffer.length > 0) {
			yield buffer.replace(/\r$/, "");
		}
	} finally {
		// 无论正常结束还是消费方提前 break，都释放底层 ReadableStream 锁。
		reader.releaseLock();
	}
}

/**
 * 逐条解析 Server-Sent Events（SSE）字节流，产出每条 `data:` 行的载荷文本。
 * 遇到 `data: [DONE]` 时立即结束；底层通过 `readLines()` 调用 `decoder.decode(..., { stream: true })` 处理跨块拆包。
 * @param body fetch 返回的响应体字节流。
 */
export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
	// 只提取以 "data:" 开头的事件载荷行，忽略注释行、event 行和空行；遇到 "[DONE]" 立即终止流。
	for await (const line of readLines(body)) {
		if (!line.startsWith("data:")) continue;
		const payload = line.slice(5).trim();
		if (payload.length === 0) continue;
		if (payload === "[DONE]") return;
		yield payload;
	}
}

/**
 * 逐行解析 NDJSON（换行分隔 JSON）字节流，产出每一行解析后的 JSON 对象。
 * 底层通过 `readLines()` 调用 `decoder.decode(..., { stream: true })` 处理跨块拆包，跳过空行并用 `JSON.parse()` 解析。
 * @param body fetch 返回的响应体字节流。
 */
export async function* parseNDJSON(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
	// 每行本身就是一条完整 JSON，跳过空行后直接反序列化产出。
	for await (const line of readLines(body)) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		yield JSON.parse(trimmed) as unknown;
	}
}
