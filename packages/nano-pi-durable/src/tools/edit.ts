import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { obj, type Static, str } from "nano-pi-schema";
import { defineTool } from "../harness/define.ts";
import type { ToolRegistration } from "../harness/types.ts";
import { resolveWorkspacePath } from "./path-utils.ts";

/** `edit` 工具的参数 Schema。 */
const editSchema = obj({
	path: str({ description: "相对于工作区根目录的文件路径。" }),
	oldText: str({ description: "待替换的原始文本片段（必须在文件中唯一出现）。" }),
	newText: str({ description: "替换后的新文本片段。" }),
});

/**
 * `edit` 工具的静态参数类型（自动展开为 `{ path: string; oldText: string; newText: string }`）。
 *
 * `editSchema` 保持模块私有，单独导出该类型供外部消费者（如 `beforeTool` 钩子检查参数、测试或 UI 渲染）复用。
 */
export type EditToolInput = Static<typeof editSchema>;

/** `edit` 工具的配置选项。 */
export type EditToolOptions = {
	readonly cwd: string;
};

/**
 * 创建内置 `edit` 工具。
 *
 * 与官方差异：采用精确唯一子串替换，省略行尾归一化与统一 diff 详情生成。
 */
export function createEditTool(options: EditToolOptions): ToolRegistration<typeof editSchema> {
	const root = resolve(options.cwd);
	return defineTool({
		name: "edit",
		description: "在工作区文件中精确查找并替换一段唯一文本。",
		parameters: editSchema,
		async execute(args) {
			const target = resolveWorkspacePath(root, args.path);
			const source = await readFile(target, "utf8");
			const first = source.indexOf(args.oldText);
			if (first === -1) {
				throw new Error(`在 "${args.path}" 中未找到待替换文本。`);
			}
			if (source.indexOf(args.oldText, first + args.oldText.length) !== -1) {
				throw new Error(`"${args.path}" 中存在多处匹配，请提供更多上下文以唯一确定替换位置。`);
			}
			const next = `${source.slice(0, first)}${args.newText}${source.slice(first + args.oldText.length)}`;
			await writeFile(target, next, "utf8");
			return { output: `已更新 ${args.path}。` };
		},
	});
}
