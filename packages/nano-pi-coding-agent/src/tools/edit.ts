// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { AgentTool } from "nano-pi-agent-core";
import { obj, str } from "nano-pi-schema";

const editParams = obj({
	path: str({ description: "要修改的文件路径（相对 cwd 或绝对路径）" }),
	oldText: str({ description: "必须与原文件精确且唯一匹配的旧文本片段" }),
	newText: str({ description: "替换后的新文本片段" }),
});

/**
 * 创建内置 `edit` 工具：通过 `oldText` → `newText` 精确唯一匹配替换文件内容，防止误改。
 * 与官方 `pi-coding-agent` 的差异：官方还支持单次调用批量传入多段 `edits[]` 与模糊空白匹配。
 */
export function createEditTool(cwd: string): AgentTool<typeof editParams> {
	return {
		name: "edit",
		label: "Edit",
		description: "精确替换文件中的唯一文本片段。oldText 必须在文件中恰好出现一次。",
		parameters: editParams,
		async execute(_toolCallId, params) {
			// biome-ignore lint/correctness/noUnusedVariables: 完成 TODO 后删除这一行
			const targetPath = isAbsolute(params.path) ? params.path : resolve(cwd, params.path);

			// 1. 使用 readFileSync(targetPath, "utf8") 读取原文件内容；
			// 2. 统计 params.oldText 在原文中出现的次数（可用 content.split(params.oldText).length - 1）：
			//    - 若 params.oldText 为空或出现 0 次，抛出 Error 说明未找到匹配片段；
			//    - 若出现超过 1 次，抛出 Error 说明匹配不唯一，要求提供更多上下文；
			// 3. 恰好出现 1 次时，替换并调用 writeFileSync(targetPath, updated, "utf8") 写回磁盘，返回成功结果。
			// TODO: 实现精确唯一匹配替换（0 处与多处匹配均抛错，唯一匹配时替换写回）
			throw new Error("TODO: 尚未实现 edit 工具");
		},
	};
}
