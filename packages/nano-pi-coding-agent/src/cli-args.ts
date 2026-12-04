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
	version: boolean;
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
		"  -v, --version            显示版本号",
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
	argv: string[],
	defaults: { cwd?: string; agentDir?: string } = {},
): ParsedCliArgs {
	const defaultCwd = resolve(defaults.cwd ?? process.cwd());
	const defaultAgentDir = resolve(defaults.agentDir ?? join(homedir(), ".nano-pi", "agent"));

	let explicitMode: CliMode | undefined;
	let print = false;
	let cwd = defaultCwd;
	let agentDir = defaultAgentDir;
	let sessionDir: string | undefined;
	let noSession = false;
	let offline = false;
	let help = false;
	let version = false;
	const extensions: string[] = [];
	const excludeTools: string[] = [];
	const positional: string[] = [];

	const takeValue = (index: number, flag: string): string => {
		const value = argv[index + 1];
		if (!value || value.startsWith("-")) {
			throw new Error(`参数 ${flag} 缺少取值`);
		}
		return value;
	};

	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		if (!token || token === "--") {
			continue;
		}
		if (token === "-h" || token === "--help") {
			help = true;
		} else if (token === "-v" || token === "--version") {
			version = true;
		} else if (token === "-p" || token === "--print") {
			print = true;
		} else if (token === "--no-session") {
			noSession = true;
		} else if (token === "--offline") {
			offline = true;
		} else if (token === "--mode") {
			const value = takeValue(i, token);
			if (value !== "text" && value !== "json" && value !== "rpc" && value !== "interactive") {
				throw new Error(`不支持的运行模式：${value}`);
			}
			explicitMode = value;
			i++;
		} else if (token === "--cwd") {
			cwd = resolve(takeValue(i, token));
			i++;
		} else if (token === "--agent-dir") {
			agentDir = resolve(takeValue(i, token));
			i++;
		} else if (token === "--session-dir") {
			sessionDir = resolve(takeValue(i, token));
			i++;
		} else if (token === "-e" || token === "--extension") {
			extensions.push(takeValue(i, token));
			i++;
		} else if (token === "--exclude-tool") {
			excludeTools.push(takeValue(i, token));
			i++;
		} else if (token.startsWith("-")) {
			throw new Error(`未知命令行参数：${token}`);
		} else {
			positional.push(token);
		}
	}

	const mode: CliMode = explicitMode ?? (print ? "text" : "interactive");
	const prompt = positional.length > 0 ? positional.join(" ") : undefined;

	return {
		mode,
		print: print || mode === "text" || mode === "json",
		cwd,
		agentDir,
		sessionDir,
		noSession,
		offline,
		extensions,
		excludeTools,
		prompt,
		help,
		version,
	};
}
