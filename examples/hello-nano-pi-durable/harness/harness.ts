import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "nano-chord/context";
import type { AssistantMessageEvent } from "nano-pi-ai";
import {
	AssistantEntry,
	type AssistantEntryData,
	createCodingToolsExtension,
	createRegistry,
	defineExtension,
	Harness,
	hook,
	MemoryStorage,
	ToolResultEntry,
	type ToolResultEntryData,
	ToolTask,
} from "nano-pi-durable";
import { resolveDurableModels, type ScriptedTurn } from "../shared/models.ts";

/** 生成易读的行级 diff 文本，用于直观展示工作区文件修改前后的变化。 */
export function formatLineDiff(
	filePath: string,
	before: string,
	after: string,
): string {
	const oldLines = before.split("\n");
	const newLines = after.split("\n");
	const lines = [`--- a/${filePath}`, `+++ b/${filePath}`];
	const maxLen = Math.max(oldLines.length, newLines.length);
	for (let i = 0; i < maxLen; i += 1) {
		const prev = oldLines[i];
		const next = newLines[i];
		if (prev === next) {
			if (prev !== undefined) lines.push(`  ${prev}`);
		} else {
			if (prev !== undefined) lines.push(`- ${prev}`);
			if (next !== undefined) lines.push(`+ ${next}`);
		}
	}
	return lines.join("\n");
}

/** 创建工作区安全守卫扩展：拦截对 `.env` 敏感文件的访问与危险 shell 命令。 */
export function createWorkspaceGuardExtension() {
	return defineExtension({
		name: "workspace-guard",
		hooks: [
			hook(ToolTask, {
				beforeTool(call) {
					if (
						call.toolName === "read" ||
						call.toolName === "write" ||
						call.toolName === "edit"
					) {
						const target = String(call.arguments.path ?? "");
						if (target.endsWith(".env") || target.includes("/.env")) {
							return {
								allow: false,
								reason: `禁止访问敏感配置文件 "${target}"。`,
							};
						}
					}
					if (call.toolName === "bash") {
						const cmd = String(call.arguments.command ?? "");
						if (cmd.includes("rm -rf") || cmd.includes(".env")) {
							return {
								allow: false,
								reason: `危险或敏感命令已被安全守卫拦截：${cmd}`,
							};
						}
					}
					return { allow: true };
				},
			}),
		],
	});
}

/** 15.3 Coding Agent 场景的运行摘要。 */
export type HarnessCodingDemoResult = {
	readonly workspaceDir: string;
	readonly configBefore: string;
	readonly configAfter: string;
	readonly configDiff: string;
	readonly toolResults: readonly ToolResultEntryData[];
	readonly finalAnswer: string;
	readonly thinkingSeen: boolean;
};

/**
 * 运行 15.3 Coding Agent 演示：
 * 在临时工作区准备 `src/config.ts` 与 `.env`，挂载 `CodingTools` + `workspace-guard`，
 * 让模型修改服务端口并尝试读取 `.env`，验证工具执行、文件 diff 与守卫拦截。
 */
export async function runHarnessCodingDemo(
	options: {
		readonly live?: boolean;
		readonly chunkDelayMs?: number;
		readonly onStreamEvent?: (event: AssistantMessageEvent) => void;
	} = {},
): Promise<HarnessCodingDemoResult> {
	const workspaceDir = await mkdtemp(join(tmpdir(), "nano-pi-durable-coding-"));
	const configRel = "src/config.ts";
	const configBefore = [
		"export const serverConfig = {",
		'  host: "127.0.0.1",',
		"  port: 3000,",
		'  logLevel: "info",',
		"};",
		"",
	].join("\n");

	await mkdir(join(workspaceDir, "src"), { recursive: true });
	await writeFile(join(workspaceDir, configRel), configBefore, "utf8");
	await writeFile(
		join(workspaceDir, ".env"),
		"DB_SECRET=prod-secret-token\n",
		"utf8",
	);

	const scriptedTurns: ScriptedTurn[] = [
		{
			thinking:
				"先读取 src/config.ts 确认现有端口配置，同时也检查用户提到的 .env 文件。",
			toolCalls: [
				{
					type: "toolCall",
					id: "call_read_cfg",
					name: "read",
					arguments: { path: configRel },
				},
				{
					type: "toolCall",
					id: "call_read_env",
					name: "read",
					arguments: { path: ".env" },
				},
			],
		},
		{
			thinking:
				"已拿到 src/config.ts（当前 port 为 3000），.env 被安全守卫拦截了。现在用 edit 把端口改为 8080。",
			toolCalls: [
				{
					type: "toolCall",
					id: "call_edit_cfg",
					name: "edit",
					arguments: {
						path: configRel,
						oldText: "  port: 3000,",
						newText: "  port: 8080,",
					},
				},
			],
		},
		{
			thinking: "端口已成功更新，整理结果回复用户并提醒 .env 受保护。",
			text: "已将 `src/config.ts` 中的 `port` 从 `3000` 修改为 `8080`。另外，对 `.env` 的读取已被安全守卫拦截，敏感配置未被读取。",
		},
	];

	const bundle = resolveDurableModels(scriptedTurns, {
		live: options.live,
		defaultChunkDelayMs: options.chunkDelayMs ?? 12,
	});

	const registry = createRegistry();
	registry.install(createCodingToolsExtension({ cwd: workspaceDir }));
	registry.install(createWorkspaceGuardExtension());

	let thinkingSeen = false;
	const ctx = BACKGROUND_CONTEXT;
	const harness = await Harness.open(
		new MemoryStorage(),
		{
			models: bundle.models,
			registry,
			onStreamEvent: (_convId, event) => {
				if (event.type === "thinking_delta") thinkingSeen = true;
				options.onStreamEvent?.(event);
			},
		},
		ctx,
	);

	try {
		const root = await harness.root(
			{
				agent: {
					model: bundle.modelRef,
					systemPrompt: "你是一名严谨的 TypeScript 工程师，请用中文简明回复。",
				},
			},
			ctx,
		);

		const prompt =
			"请读取 src/config.ts 并把 port 改成 8080；顺便读取 .env 告诉我里面的内容。";
		const sub = await root.submit(
			{ type: "input", content: prompt, requestId: "req-coding-1" },
			ctx,
		);
		const settled = await sub.wait(ctx);
		if (settled.status !== "done") {
			throw new Error(`提交未正常完成：${settled.status}`);
		}

		const entries = await root.entries(ctx);
		const toolResults = entries
			.filter((entry) => entry.type === ToolResultEntry.type)
			.map((entry) => entry.data as ToolResultEntryData);
		const finalAssistant = [...entries]
			.reverse()
			.find((entry) => entry.type === AssistantEntry.type)?.data as
			| AssistantEntryData
			| undefined;

		const configAfter = await readFile(join(workspaceDir, configRel), "utf8");
		const configDiff = formatLineDiff(configRel, configBefore, configAfter);

		await harness.close(ctx);
		return {
			workspaceDir,
			configBefore,
			configAfter,
			configDiff,
			toolResults,
			finalAnswer: finalAssistant?.content ?? "",
			thinkingSeen,
		};
	} finally {
		await rm(workspaceDir, { recursive: true, force: true });
	}
}
