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
			const targetPath = isAbsolute(params.path) ? params.path : resolve(cwd, params.path);

			// 1. 使用 readFileSync(targetPath, "utf8") 读取原文件内容；
			const content = readFileSync(targetPath, "utf8");

			// 2. 统计 params.oldText 在原文中出现的次数（可用 content.split(params.oldText).length - 1）：
			//    - 若 params.oldText 为空或出现 0 次，抛出 Error 说明未找到匹配片段；
			//    - 若出现超过 1 次，抛出 Error 说明匹配不唯一，要求提供更多上下文；
			if (!params.oldText) {
				throw new Error(`edit 失败：oldText 不能为空（文件：${params.path}）`);
			}
			const parts = content.split(params.oldText);
			const matchCount = parts.length - 1;
			if (matchCount === 0) {
				throw new Error(`edit 失败：在 ${params.path} 中未找到精确匹配的 oldText`);
			}
			if (matchCount > 1) {
				throw new Error(
					`edit 失败：在 ${params.path} 中匹配到 ${matchCount} 处 oldText，请补充更多上下文确保唯一匹配`,
				);
			}

			// 3. 恰好出现 1 次时，替换并调用 writeFileSync(targetPath, updated, "utf8") 写回磁盘，返回成功结果。
			const updated = parts.join(params.newText);
			writeFileSync(targetPath, updated, "utf8");
			return {
				content: [{ type: "text", text: `已精确更新 ${params.path}` }],
				details: { path: targetPath, replacements: 1 },
			};
		},
	};
}
