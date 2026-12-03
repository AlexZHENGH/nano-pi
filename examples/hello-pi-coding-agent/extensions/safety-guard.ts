import { readdirSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import {
	defineTool,
	type ExtensionAPI,
	isToolCallEventType,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** 禁止通过 `bash` 工具直接执行的高危命令模式。 */
export const DANGEROUS_BASH_PATTERNS: ReadonlyArray<{
	pattern: RegExp;
	label: string;
}> = [
	{ pattern: /\brm\s+-[^\s]*r[^\s]*f|\brm\s+-[^\s]*f[^\s]*r/, label: "rm -rf" },
	{ pattern: /\bsudo\b/, label: "sudo" },
	{ pattern: /\bchmod\s+777\b/, label: "chmod 777" },
];

/** 禁止通过 `write` / `edit` 修改的敏感文件或目录片段。 */
export const PROTECTED_PATH_SEGMENTS = [".env", ".git", "node_modules"];

/** 检查 `bash` 命令是否命中高危规则；命中时返回可读原因，安全时返回 `undefined`。 */
export function matchDangerousCommand(command: string): string | undefined {
	for (const rule of DANGEROUS_BASH_PATTERNS) {
		if (rule.pattern.test(command)) {
			return `权限守卫已拦截高危命令（命中规则 ${rule.label}）：${command}`;
		}
	}
	return undefined;
}

/**
 * 检查写入/编辑目标路径是否越界（逃逸工作区根目录）或命中受保护敏感路径；
 * 不允许修改时返回可读原因，允许时返回 `undefined`。
 */
export function matchProtectedWritePath(
	cwd: string,
	targetPath: string,
): string | undefined {
	const resolvedCwd = resolve(cwd);
	const resolvedTarget = isAbsolute(targetPath)
		? resolve(targetPath)
		: resolve(resolvedCwd, targetPath);
	const rel = relative(resolvedCwd, resolvedTarget);

	// 相对路径以 `..` 开头或跨盘符变成绝对路径，说明企图越出工作区根目录。
	if (rel.startsWith("..") || isAbsolute(rel)) {
		return `权限守卫已拦截工作区外路径写入：${targetPath}`;
	}

	const segments = rel.split(/[\\/]/).filter(Boolean);
	for (const segment of segments) {
		if (
			PROTECTED_PATH_SEGMENTS.some(
				(rule) => segment === rule || segment.startsWith(`${rule}.`),
			)
		) {
			return `权限守卫已拦截受保护敏感路径写入：${targetPath}`;
		}
	}

	return undefined;
}

/** 读取指定目录下的顶层条目列表，供 `project_stats` 自定义工具返回。 */
export function listWorkspaceEntries(
	cwd: string,
	includeHidden: boolean,
): string[] {
	return readdirSync(cwd, { withFileTypes: true })
		.filter((entry) => includeHidden || !entry.name.startsWith("."))
		.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
		.sort();
}

/**
 * 安全守卫扩展（默认导出 `ExtensionFactory`）：
 * 既可在 SDK 中通过 `DefaultResourceLoader({ extensionFactories: [safetyGuardExtension] })` 挂载，
 * 也可在 CLI 中通过 `pi --extension extensions/safety-guard.ts` 直接加载。
 */
export default function safetyGuardExtension(pi: ExtensionAPI): void {
	// 1. 注册 `tool_call` 事件守卫：
	//    - 若 isToolCallEventType("bash", event)，调用 matchDangerousCommand(event.input.command)，
	//      命中时返回 { block: true, reason }；
	//    - 若 isToolCallEventType("write", event) || isToolCallEventType("edit", event)，
	//      调用 matchProtectedWritePath(ctx.cwd, event.input.path)，命中时返回 { block: true, reason }。
	pi.on("tool_call", (event, ctx) => {
		if (isToolCallEventType("bash", event)) {
			const reason = matchDangerousCommand(event.input.command);
			if (reason) {
				return { block: true, reason };
			}
		}

		if (
			isToolCallEventType("write", event) ||
			isToolCallEventType("edit", event)
		) {
			const reason = matchProtectedWritePath(ctx.cwd, event.input.path);
			if (reason) {
				return { block: true, reason };
			}
		}

		return undefined;
	});

	// 2. 使用 pi.registerTool(defineTool({ ... })) 注册自定义只读工具 `project_stats`：
	//    - parameters: Type.Object({ includeHidden: Type.Optional(Type.Boolean({ description: "是否包含隐藏文件" })) })
	//    - execute: 调用 listWorkspaceEntries(ctx.cwd, Boolean(params.includeHidden))，
	//      返回包含条目清单与受保护路径规则的文本结果与 details。
	pi.registerTool(
		defineTool({
			name: "project_stats",
			label: "Project Stats",
			description: "统计当前工作区顶层条目，并列出当前生效的受保护路径规则。",
			promptSnippet: "Inspect workspace top-level entries and protected paths",
			parameters: Type.Object({
				includeHidden: Type.Optional(
					Type.Boolean({ description: "是否包含以点号开头的隐藏文件或目录" }),
				),
			}),
			async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
				const entries = listWorkspaceEntries(
					ctx.cwd,
					Boolean(params.includeHidden),
				);
				const summary = [
					`工作区目录：${ctx.cwd}`,
					`顶层条目（共 ${entries.length} 项）：${entries.join(", ") || "(空)"}`,
					`受保护路径规则：${PROTECTED_PATH_SEGMENTS.join(", ")}`,
				].join("\n");

				return {
					content: [{ type: "text", text: summary }],
					details: {
						cwd: ctx.cwd,
						entryCount: entries.length,
						entries,
						protectedSegments: [...PROTECTED_PATH_SEGMENTS],
					},
				};
			},
		}),
	);
}
