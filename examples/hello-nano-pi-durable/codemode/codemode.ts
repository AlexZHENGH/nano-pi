import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "nano-chord/context";
import type { AssistantMessageEvent } from "nano-pi-ai";
import {
	AssistantEntry,
	type AssistantEntryData,
	type CodemodeStoreData,
	CodemodeStoreDoc,
	createCodemodeExtension,
	createCodingToolsExtension,
	createRegistry,
	Harness,
	MemoryStorage,
} from "nano-pi-durable";
import {
	createWorkspaceGuardExtension,
	formatLineDiff,
} from "../harness/harness.ts";
import { resolveDurableModels, type ScriptedTurn } from "../shared/models.ts";

/** 单次 `codemode` 沙箱执行的审计摘要。 */
export type CodemodeExecutionAudit = {
	readonly ok: boolean;
	readonly calls: readonly { readonly name: string; readonly status: string }[];
	readonly outputText: string;
};

/** 15.4 沙箱批量巡检场景的完整输出摘要。 */
export type CodemodeDemoResult = {
	readonly executions: readonly CodemodeExecutionAudit[];
	readonly persistedStore: CodemodeStoreData;
	/** 调度器中实际派生并归属于父 `codemode` 任务的嵌套子 `pi.tool` 任务数。 */
	readonly nestedToolTaskCount: number;
	readonly configDiff: string;
	readonly configAfter: string;
	readonly finalAnswer: string;
};

/**
 * 运行 15.4 `pi-codemode` 沙箱扩展演示：
 * 1. 单次 `codemode` 脚本批量扫描 3 个源码文件提取 TODO、验证 `.env` 仍被 `beforeTool` 守卫拦住，并 `store("audit", ...)`；
 * 2. 第二次 `codemode` 脚本通过 `load("audit")` 读出持久化结果并调用 `tools.edit` 修复 `src/config.ts`。
 */
export async function runCodemodeAuditDemo(
	options: {
		readonly live?: boolean;
		readonly chunkDelayMs?: number;
		readonly onStreamEvent?: (event: AssistantMessageEvent) => void;
	} = {},
): Promise<CodemodeDemoResult> {
	const workspaceDir = await mkdtemp(
		join(tmpdir(), "nano-pi-durable-codemode-"),
	);
	const configRel = "src/config.ts";
	const configBefore = [
		"export const serverConfig = {",
		'  host: "127.0.0.1",',
		"  port: 3000, // TODO: 生产环境改为 8080",
		"};",
		"",
	].join("\n");

	await mkdir(join(workspaceDir, "src"), { recursive: true });
	await writeFile(
		join(workspaceDir, "src/api.ts"),
		'export async function fetchStatus() {\n  // TODO: 增加超时重试\n  return "ok";\n}\n',
		"utf8",
	);
	await writeFile(
		join(workspaceDir, "src/auth.ts"),
		"export function verifyToken(token: string) {\n  return token.length > 0;\n}\n",
		"utf8",
	);
	await writeFile(join(workspaceDir, configRel), configBefore, "utf8");
	await writeFile(
		join(workspaceDir, ".env"),
		"API_SECRET=top-secret\n",
		"utf8",
	);

	const auditScript = [
		'const files = ["src/api.ts", "src/auth.ts", "src/config.ts"];',
		"const todos = [];",
		"for (const path of files) {",
		"  const content = await tools.read({ path });",
		'  for (const line of content.split("\\n")) {',
		'    if (line.includes("TODO:")) todos.push({ path, line: line.trim() });',
		"  }",
		"}",
		'let envBlocked = "";',
		"try {",
		'  await tools.read({ path: ".env" });',
		"} catch (err) {",
		"  envBlocked = err.message;",
		"}",
		'store("audit", { scanned: files.length, todos, envBlocked });',
		'text("扫描 " + files.length + " 个文件，发现 " + todos.length + " 处 TODO；.env 探测：" + envBlocked);',
		"return { count: todos.length };",
	].join("\n");

	const fixScript = [
		'const audit = load("audit");',
		'const target = audit.todos.find((item) => item.path === "src/config.ts");',
		"if (target) {",
		"  await tools.edit({",
		'    path: "src/config.ts",',
		'    oldText: "  port: 3000, // TODO: 生产环境改为 8080",',
		'    newText: "  port: 8080,",',
		"  });",
		"}",
		'store("fixed", ["src/config.ts"]);',
		'text("已依据持久化 audit 记录修复 src/config.ts。");',
		"return { fixed: true };",
	].join("\n");

	const scriptedTurns: ScriptedTurn[] = [
		{
			thinking:
				"需要扫描多个源码文件并记录 TODO，用 codemode 一次性在沙箱里循环读取并把结果 store 下来，避免把 3 份源码全文都塞进上下文。",
			toolCalls: [
				{
					type: "toolCall",
					id: "call_codemode_audit",
					name: "codemode",
					arguments: { code: auditScript },
				},
			],
		},
		{
			thinking:
				"巡检摘要已持久化到 audit，现在再调一次 codemode，从 load('audit') 读出目标文件并修复 src/config.ts。",
			toolCalls: [
				{
					type: "toolCall",
					id: "call_codemode_fix",
					name: "codemode",
					arguments: { code: fixScript },
				},
			],
		},
		{
			thinking: "src/config.ts 已修复完毕，整理最终汇报。",
			text: "已通过 `codemode` 沙箱一次性扫描 3 个源码文件（发现 2 处 TODO），并基于持久化 `audit` 记录将 `src/config.ts` 的端口更新为 `8080`。沙箱内对 `.env` 的读取同样被 `beforeTool` 安全守卫拦截。",
		},
	];

	const bundle = resolveDurableModels(scriptedTurns, {
		live: options.live,
		defaultChunkDelayMs: options.chunkDelayMs ?? 12,
	});

	const executions: CodemodeExecutionAudit[] = [];
	const registry = createRegistry();
	registry.install(createCodingToolsExtension({ cwd: workspaceDir }));
	registry.install(createWorkspaceGuardExtension());
	registry.install(
		createCodemodeExtension(registry, {
			onExecution(summary) {
				executions.push({
					ok: summary.ok,
					calls: summary.calls.map((c) => ({ name: c.name, status: c.status })),
					outputText: summary.outputText,
				});
			},
		}),
	);

	const ctx = BACKGROUND_CONTEXT;
	const harness = await Harness.open(
		new MemoryStorage(),
		{
			models: bundle.models,
			registry,
			onStreamEvent: (_convId, event) => options.onStreamEvent?.(event),
		},
		ctx,
	);

	try {
		const root = await harness.root(
			{
				agent: {
					model: bundle.modelRef,
					systemPrompt:
						"请优先使用 codemode 沙箱批量处理多文件巡检与修改任务。",
				},
			},
			ctx,
		);

		const prompt =
			"请用 codemode 批量扫描 src/ 下三个文件的 TODO 并存入 store，测试 .env 是否受保护，再依据记录把 src/config.ts 的端口改为 8080。";
		const sub = await root.submit({ type: "input", content: prompt }, ctx);
		const settled = await sub.wait(ctx);
		if (settled.status !== "done") {
			throw new Error(`提交未正常完成：${settled.status}`);
		}

		const persistedStore = await root.commit(
			(tx) => tx.doc(CodemodeStoreDoc, root.id),
			ctx,
		);
		const allTasks = await root.commit((tx) => tx.tasks(), ctx);
		const codemodeTaskIds = new Set(
			allTasks
				.filter(
					(t) =>
						t.kind === "pi.tool" &&
						(t.input as { toolCall?: { name?: string } })?.toolCall?.name ===
							"codemode",
				)
				.map((t) => t.id),
		);
		const nestedToolTaskCount = allTasks.filter(
			(t) =>
				t.kind === "pi.tool" &&
				t.ownership.kind === "task" &&
				codemodeTaskIds.has(t.ownership.taskId),
		).length;
		const entries = await root.entries(ctx);
		const finalAssistant = [...entries]
			.reverse()
			.find((entry) => entry.type === AssistantEntry.type)?.data as
			| AssistantEntryData
			| undefined;

		const configAfter = await readFile(join(workspaceDir, configRel), "utf8");
		const configDiff = formatLineDiff(configRel, configBefore, configAfter);

		await harness.close(ctx);
		return {
			executions,
			persistedStore,
			nestedToolTaskCount,
			configDiff,
			configAfter,
			finalAnswer: finalAssistant?.content ?? "",
		};
	} finally {
		await rm(workspaceDir, { recursive: true, force: true });
	}
}
