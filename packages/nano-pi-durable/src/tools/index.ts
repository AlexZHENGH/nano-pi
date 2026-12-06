import { resolve } from "node:path";
import { defineExtension, section } from "../harness/define.ts";
import type { Extension } from "../harness/types.ts";
import { createBashTool } from "./bash.ts";
import { createEditTool } from "./edit.ts";
import { createReadTool } from "./read.ts";
import { createWriteTool } from "./write.ts";

/** 标准 `CodingTools` 扩展的配置选项。 */
export type CodingToolsOptions = {
	/** 编码工具允许访问的工作区根目录，所有文件路径严格限制在该目录内。 */
	readonly cwd: string;
	/** 命令输出的最大保留字符数，避免超长 stdout 撑爆上下文，默认 8000。 */
	readonly maxOutputChars?: number;
};

/**
 * 创建标准编码工具扩展（`read` / `write` / `edit` / `bash`）。
 *
 * `Harness` 内核不硬编码任何文件或命令行能力，而是将四个独立工具通过声明式 `defineExtension()` 装配进 `Registry`。
 */
export function createCodingToolsExtension(options: CodingToolsOptions): Extension {
	const root = resolve(options.cwd);
	return defineExtension({
		name: "coding-tools",
		sections: [
			section(
				"coding-workspace",
				() =>
					`当前工作区根目录为 ${root}。请使用 read / write / edit / bash 工具完成文件检查与修改。`,
			),
		],
		tools: [
			createReadTool({ cwd: root }),
			createWriteTool({ cwd: root }),
			createEditTool({ cwd: root }),
			createBashTool({ cwd: root, maxOutputChars: options.maxOutputChars }),
		],
	});
}

export { type BashToolInput, type BashToolOptions, createBashTool } from "./bash.ts";
export { createEditTool, type EditToolInput, type EditToolOptions } from "./edit.ts";
export { resolveWorkspacePath } from "./path-utils.ts";
export { createReadTool, type ReadToolInput, type ReadToolOptions } from "./read.ts";
export { createWriteTool, type WriteToolInput, type WriteToolOptions } from "./write.ts";
