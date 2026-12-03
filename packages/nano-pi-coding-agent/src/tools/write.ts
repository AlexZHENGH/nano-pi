import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type { AgentTool } from "nano-pi-agent-core";
import { obj, str } from "nano-pi-schema";

const writeParams = obj({
	path: str({ description: "要写入的文件路径（相对 cwd 或绝对路径）" }),
	content: str({ description: "完整文件内容（UTF-8）" }),
});

/**
 * 创建内置 `write` 工具：自动创建缺失的父目录并写入完整文件。
 */
export function createWriteTool(cwd: string): AgentTool<typeof writeParams> {
	return {
		name: "write",
		label: "Write",
		description: "创建新文件或完整覆盖已有文件，自动创建缺失的父目录。",
		parameters: writeParams,
		async execute(_toolCallId, params) {
			const targetPath = isAbsolute(params.path) ? params.path : resolve(cwd, params.path);
			mkdirSync(dirname(targetPath), { recursive: true });
			writeFileSync(targetPath, params.content, "utf8");
			const bytes = Buffer.byteLength(params.content, "utf8");
			return {
				content: [
					{
						type: "text",
						text: `已写入 ${params.path}（${bytes} 字节）`,
					},
				],
				details: { path: targetPath, bytes },
			};
		},
	};
}
