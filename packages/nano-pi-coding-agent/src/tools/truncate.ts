/** 内置工具单次输出默认最多保留的行数（与官方 `pi-coding-agent` 保持同量级）。 */
export const DEFAULT_MAX_LINES = 2000;

/** 内置工具单次输出默认最多保留的字节数（50KB）。 */
export const DEFAULT_MAX_BYTES = 50 * 1024;

/** 截断配置选项。 */
export type TruncateOptions = {
	maxLines?: number;
	maxBytes?: number;
};

/** 截断结果元数据。 */
export type TruncationResult = {
	content: string;
	truncated: boolean;
	totalLines: number;
	outputLines: number;
	totalBytes: number;
	outputBytes: number;
};

/**
 * 保留文本头部内容（适合 `read` 工具：文件阅读通常从前向后，超出后提示用 `offset` 续读）。
 */
export function truncateHead(text: string, options: TruncateOptions = {}): TruncationResult {
	const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	const totalBytes = Buffer.byteLength(text, "utf8");
	const lines = text.split("\n");
	const totalLines = lines.length;

	if (totalLines <= maxLines && totalBytes <= maxBytes) {
		return {
			content: text,
			truncated: false,
			totalLines,
			outputLines: totalLines,
			totalBytes,
			outputBytes: totalBytes,
		};
	}

	const kept: string[] = [];
	let keptBytes = 0;
	for (const line of lines) {
		if (kept.length >= maxLines) break;
		const lineBytes = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
		if (keptBytes + lineBytes > maxBytes) break;
		kept.push(line);
		keptBytes += lineBytes;
	}

	const content = kept.join("\n");
	return {
		content,
		truncated: true,
		totalLines,
		outputLines: kept.length,
		totalBytes,
		outputBytes: Buffer.byteLength(content, "utf8"),
	};
}

/**
 * 保留文本尾部内容（适合 `bash` 工具：命令报错与测试汇总通常出现在输出末尾）。
 */
export function truncateTail(text: string, options: TruncateOptions = {}): TruncationResult {
	const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	const totalBytes = Buffer.byteLength(text, "utf8");
	const lines = text.split("\n");
	const totalLines = lines.length;

	if (totalLines <= maxLines && totalBytes <= maxBytes) {
		return {
			content: text,
			truncated: false,
			totalLines,
			outputLines: totalLines,
			totalBytes,
			outputBytes: totalBytes,
		};
	}

	const kept: string[] = [];
	let keptBytes = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		if (kept.length >= maxLines) break;
		const line = lines[i] ?? "";
		const lineBytes = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
		if (keptBytes + lineBytes > maxBytes) break;
		kept.unshift(line);
		keptBytes += lineBytes;
	}

	const content = kept.join("\n");
	return {
		content,
		truncated: true,
		totalLines,
		outputLines: kept.length,
		totalBytes,
		outputBytes: Buffer.byteLength(content, "utf8"),
	};
}
