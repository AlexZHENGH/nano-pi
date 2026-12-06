import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { obj, type Static, str } from "nano-pi-schema";
import { defineTool } from "../harness/define.ts";
import type { ToolRegistration } from "../harness/types.ts";
import { resolveWorkspacePath } from "./path-utils.ts";

/** `read` 工具的参数 Schema，通过 `Static<typeof readSchema>` 自动推导 `execute(args)` 的参数类型。 */
const readSchema = obj({
	path: str({ description: "相对于工作区根目录的文件路径。" }),
});

/**
 * `read` 工具的静态参数类型（自动展开为 `{ path: string }`）。
 *
 * `defineTool` 仅负责推导工具内部 `execute(args)` 的类型；由于 `readSchema` 保持模块私有，
 * 这里单独导出静态输入类型，供外部消费者（如 `beforeTool` 钩子检查参数、测试或 UI 渲染）复用。
 */
export type ReadToolInput = Static<typeof readSchema>;

/** `read` 工具的配置选项。 */
export type ReadToolOptions = {
	readonly cwd: string;
};

/**
 * 创建内置 `read` 工具。
 *
 * 与官方差异：省略了 `offset`/`limit` 分页截断与图片多模态读取，聚焦工作区文本读取与目录逃逸防护。
 */
export function createReadTool(options: ReadToolOptions): ToolRegistration<typeof readSchema> {
	const root = resolve(options.cwd);
	return defineTool({
		name: "read",
		description: "读取工作区内指定路径的文本文件内容。",
		parameters: readSchema,
		async execute(args) {
			const target = resolveWorkspacePath(root, args.path);
			const content = await readFile(target, "utf8");
			return { output: content };
		},
	});
}
