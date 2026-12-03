import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { AgentTool } from "nano-pi-agent-core";
import { int, obj, opt, str } from "nano-pi-schema";
import { truncateHead } from "./truncate.ts";

const readParams = obj({
	path: str({ description: "要读取的文件路径（相对 cwd 或绝对路径）" }),
	offset: opt(int({ description: "起始行号（从 1 开始，可选）", minimum: 1 })),
	limit: opt(int({ description: "最多读取的行数（可选）", minimum: 1 })),
});

/**
 * 创建内置 `read` 工具：读取 UTF-8 文本文件，支持 `offset` / `limit` 分页并对超长内容做头部截断。
 * 与官方 `pi-coding-agent` 的差异：省略了图片文件的 base64 多模态读取。
 */
export function createReadTool(cwd: string): AgentTool<typeof readParams> {
	return {
		name: "read",
		label: "Read",
		description: "读取文件内容，支持通过 offset 与 limit 按行分段读取。",
		parameters: readParams,
		async execute(_toolCallId, params) {
			const targetPath = isAbsolute(params.path) ? params.path : resolve(cwd, params.path);
			const raw = readFileSync(targetPath, "utf8");
			const allLines = raw.split("\n");

			const startLine = params.offset ?? 1;
			if (startLine > allLines.length) {
				throw new Error(`offset=${startLine} 超出文件总行数（共 ${allLines.length} 行）`);
			}

			const startIndex = startLine - 1;
			const sliced =
				params.limit !== undefined
					? allLines.slice(startIndex, startIndex + params.limit)
					: allLines.slice(startIndex);
			const truncated = truncateHead(sliced.join("\n"));

			let text = truncated.content;
			if (truncated.truncated) {
				const nextOffset = startLine + truncated.outputLines;
				text += `\n\n[输出已截断：显示 ${truncated.outputLines}/${truncated.totalLines} 行；可传 offset=${nextOffset} 继续读取]`;
			} else if (params.limit !== undefined && startIndex + sliced.length < allLines.length) {
				const nextOffset = startLine + sliced.length;
				text += `\n\n[文件还有剩余行（共 ${allLines.length} 行）；可传 offset=${nextOffset} 继续读取]`;
			}

			return {
				content: [{ type: "text", text }],
				details: {
					path: targetPath,
					totalLines: allLines.length,
					truncated: truncated.truncated,
				},
			};
		},
	};
}
