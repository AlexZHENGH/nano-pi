import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { obj, type Static, str } from "nano-pi-schema";
import { defineTool } from "../harness/define.ts";
import type { ToolRegistration } from "../harness/types.ts";
import { resolveWorkspacePath } from "./path-utils.ts";

/** `write` 工具的参数 Schema。 */
const writeSchema = obj({
	path: str({ description: "相对于工作区根目录的文件路径。" }),
	content: str({ description: "要写入的完整文本内容。" }),
});

/**
 * `write` 工具的静态参数类型（自动展开为 `{ path: string; content: string }`）。
 *
 * `writeSchema` 保持模块私有，单独导出该类型供外部消费者（如 `beforeTool` 钩子检查参数、测试或 UI 渲染）复用。
 */
export type WriteToolInput = Static<typeof writeSchema>;

/** `write` 工具的配置选项。 */
export type WriteToolOptions = {
	readonly cwd: string;
};

/**
 * 创建内置 `write` 工具。
 *
 * 与官方差异：直接使用 Node `node:fs/promises` 写入并自动创建父目录，省略文件变更互斥队列。
 */
export function createWriteTool(options: WriteToolOptions): ToolRegistration<typeof writeSchema> {
	const root = resolve(options.cwd);
	return defineTool({
		name: "write",
		description: "在工作区内创建或覆盖指定路径的文本文件（自动创建父目录）。",
		parameters: writeSchema,
		async execute(args) {
			const target = resolveWorkspacePath(root, args.path);
			await mkdir(dirname(target), { recursive: true });
			await writeFile(target, args.content, "utf8");
			return { output: `已写入 ${args.path}（${args.content.length} 字符）。` };
		},
	});
}
