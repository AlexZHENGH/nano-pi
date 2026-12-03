import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** `nano-pi` CLI 支持的运行模式。 */
export type CliMode = "interactive" | "text" | "json" | "rpc";

/** `parseCliArgs()` 解析后的结构化命令行参数。 */
export type ParsedCliArgs = {
	mode: CliMode;
	print: boolean;
	cwd: string;
	agentDir: string;
	sessionDir?: string;
	noSession: boolean;
	offline: boolean;
	extensions: string[];
	excludeTools: string[];
	prompt?: string;
	help: boolean;
};

/** 返回 `nano-pi` CLI 的简洁帮助信息。 */
export function formatCliHelp(): string {
	return [
		"用法：nano-pi [选项] [提示词]",
		"",
		"模式选项：",
		"  -p, --print              以非交互 print 模式运行（默认输出纯文本）",
		"  --mode <mode>            运行模式：text | json | rpc | interactive",
		"",
		"路径与会话选项：",
		"  --cwd <dir>              指定工作区目录（默认当前目录）",
		"  --agent-dir <dir>        指定全局配置目录（默认 ~/.nano-pi/agent）",
		"  --session-dir <dir>      指定 JSONL 会话目录（默认 <agent-dir>/sessions）",
		"  --no-session             禁用会话落盘，仅在内存中运行",
		"  --offline                离线占位模式（无需真实 API Key，用于 RPC 握手验证）",
		"",
		"扩展与工具选项：",
		"  -e, --extension <path>   加载外部扩展脚本（可重复指定）",
		"  --exclude-tool <name>    静态裁剪指定工具（可重复指定）",
		"  -h, --help               显示帮助信息",
	].join("\n");
}

/**
 * 解析 `nano-pi` CLI 的命令行参数。
 * - 支持 `-p` / `--print`、`--mode <text|json|rpc|interactive>`、`--cwd`、`--agent-dir`、
 *   `--session-dir`、`--no-session`、`--offline`、`-e` / `--extension`（可重复）、
 *   `--exclude-tool`（可重复）、`-h` / `--help`，以及其余位置参数拼成的 `prompt`；
 * - 若传入 `-p` / `--print` 且未显式指定 `--mode`，模式默认为 `"text"`；
 * - 未传 `-p` 且未指定 `--mode` 时，默认模式为 `"interactive"`。
 */
export function parseCliArgs(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	argv: string[],
	defaults: { cwd?: string; agentDir?: string } = {},
): ParsedCliArgs {
	const defaultCwd = resolve(defaults.cwd ?? process.cwd());
	const defaultAgentDir = resolve(defaults.agentDir ?? join(homedir(), ".nano-pi", "agent"));
	// 1. 初始化各字段（mode 暂为 undefined，print/noSession/offline/help 为 false，
	//    extensions/excludeTools/positional 为空数组）；
	// 2. 遍历 argv：
	//    - 遇到 "--" 跳过（兼容 pnpm dev -- ...）；
	//    - 解析带值参数（--mode、--cwd、--agent-dir、--session-dir、-e/--extension、--exclude-tool），
	//      缺少参数值或非法 mode 时抛出清晰错误；
	//    - 解析布尔开关（-p/--print、--no-session、--offline、-h/--help）；
	//    - 遇到未知 "-" 开关时抛出错误，其余普通参数推入 positional；
	// 3. 汇总最终 mode（explicitMode ?? (print ? "text" : "interactive")）与 prompt（positional.join(" ")）。
	// TODO: 实现 CLI 参数解析
	void defaultCwd;
	void defaultAgentDir;
	throw new Error("TODO: 尚未实现 parseCliArgs()");
}
