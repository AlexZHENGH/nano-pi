import type { AgentTool } from "nano-pi-agent-core";
import { createBashTool } from "./bash.ts";
import { createEditTool } from "./edit.ts";
import { createReadTool } from "./read.ts";
import { createWriteTool } from "./write.ts";

export { createBashTool } from "./bash.ts";
export { createEditTool } from "./edit.ts";
export { createReadTool } from "./read.ts";
export {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	type TruncateOptions,
	type TruncationResult,
	truncateHead,
	truncateTail,
} from "./truncate.ts";
export { createWriteTool } from "./write.ts";

/** 创建 Coding Agent 默认四件套内置工具（`read` / `bash` / `edit` / `write`）。 */
// biome-ignore lint/suspicious/noExplicitAny: 异构工具数组因函数参数逆变需要 any，与 nano-pi-agent-core 一致
export function createCodingTools(cwd: string): AgentTool<any>[] {
	return [createReadTool(cwd), createBashTool(cwd), createEditTool(cwd), createWriteTool(cwd)];
}
