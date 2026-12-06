import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { obj, type Static, str } from "nano-pi-schema";
import { defineTool } from "../harness/define.ts";
import type { ToolRegistration } from "../harness/types.ts";

const execFileAsync = promisify(execFile);

/** `bash` 工具的参数 Schema。 */
const bashSchema = obj({
	command: str({ description: "要在 /bin/sh 中执行的命令字符串。" }),
});

/**
 * `bash` 工具的静态参数类型（自动展开为 `{ command: string }`）。
 *
 * `bashSchema` 保持模块私有，单独导出该类型供外部消费者（如 `beforeTool` 钩子检查命令、测试或 UI 渲染）复用。
 */
export type BashToolInput = Static<typeof bashSchema>;

/** `bash` 工具的配置选项。 */
export type BashToolOptions = {
	readonly cwd: string;
	/** 命令输出的最大保留字符数，避免超长 stdout 撑爆上下文，默认 8000。 */
	readonly maxOutputChars?: number;
};

/**
 * 创建内置 `bash` 工具。
 *
 * 与官方差异：直接使用 `/bin/sh -lc` 执行并按字符数截断，省略流式尾部窗口与磁盘溢出文件。
 */
export function createBashTool(options: BashToolOptions): ToolRegistration<typeof bashSchema> {
	const root = resolve(options.cwd);
	const maxOutputChars = options.maxOutputChars ?? 8_000;
	return defineTool({
		name: "bash",
		description: "在工作区根目录下执行一条 shell 命令并返回标准输出与标准错误。",
		parameters: bashSchema,
		async execute(args, _api, signal) {
			const { stdout, stderr } = await execFileAsync("/bin/sh", ["-lc", args.command], {
				cwd: root,
				signal,
				maxBuffer: 1024 * 1024,
			});
			const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
			if (combined.length <= maxOutputChars) {
				return { output: combined || "(无输出)" };
			}
			return { output: `${combined.slice(0, maxOutputChars)}\n...(已截断)` };
		},
	});
}
