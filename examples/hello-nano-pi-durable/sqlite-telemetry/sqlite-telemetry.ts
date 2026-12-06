import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "nano-chord/context";
import {
	AssistantEntry,
	type AssistantEntryData,
	createCodingToolsExtension,
	createRegistry,
	Harness,
	openNodeSqliteStorage,
	Session,
} from "nano-pi-durable";
import { InMemoryTelemetryContext } from "nano-pi-telemetry";
import { renderTrace } from "nano-pi-telemetry/render";
import { formatLineDiff } from "../harness/harness.ts";
import { createScriptedModels } from "../shared/models.ts";

/** 15.6 SQLite 崩溃恢复与遥测追踪演示的完整摘要。 */
export type SqliteTelemetryDemoResult = {
	readonly dbPath: string;
	readonly inspectCommitBeforeResume: number;
	readonly inspectPendingTasks: number;
	readonly readOnlyRejectedWrite: boolean;
	readonly resumedAnswer: string;
	readonly requestIdReusedAfterRestart: boolean;
	readonly versionDiff: string;
	readonly traceText: string;
	readonly spanNames: readonly string[];
	readonly spanAttributesJson: string;
};

/** 默认将 SQLite 文件保存在本示例的 `output/session.sqlite` 目录下，便于直接检视。 */
export function defaultSqliteDbPath(): string {
	const here = dirname(fileURLToPath(import.meta.url));
	return resolve(here, "../output/session.sqlite");
}

/**
 * 运行 15.6 SQLite 持久化恢复与遥测全链路追踪演示：
 * 1. 启动 Coding Agent 回合后中途关闭模拟进程退出；
 * 2. 以 `readOnly: true` 无锁检视 SQLite 现场并验证只读保护；
 * 3. 重新打开同一 SQLite 文件并接入 `InMemoryTelemetryContext`，自动 `resume()` 续跑直至完成，
 *    校验跨重启 `requestId` 幂等、输出文件 diff 与 `renderTrace()` 树状追踪。
 */
export async function runSqliteTelemetryDemo(
	options: { readonly dbPath?: string } = {},
): Promise<SqliteTelemetryDemoResult> {
	const dbPath = options.dbPath ?? defaultSqliteDbPath();
	// 每次演示前清理旧库文件，保证演示过程可重复复现。
	await rm(dbPath, { force: true });
	await rm(`${dbPath}-wal`, { force: true });
	await rm(`${dbPath}-shm`, { force: true });

	const workspaceDir = await mkdtemp(join(tmpdir(), "nano-pi-durable-sqlite-"));
	const versionRel = "src/version.ts";
	const versionBefore = 'export const APP_VERSION = "0.1.0";\n';
	await mkdir(join(workspaceDir, "src"), { recursive: true });
	await writeFile(join(workspaceDir, versionRel), versionBefore, "utf8");

	const ctx = BACKGROUND_CONTEXT;
	const secretUserText =
		"请把 src/version.ts 中的版本号从 0.1.0 升级到 0.2.0。";

	try {
		// 阶段 1：启动回合并在第一轮模型生成中途关闭，模拟进程意外退出。
		const storage1 = await openNodeSqliteStorage(dbPath);
		const slowBundle = createScriptedModels(
			[
				{
					thinking: "正在检查版本号准备升级……",
					text: "正在处理中",
					chunkDelayMs: 60,
				},
			],
			{ defaultChunkDelayMs: 60 },
		);
		const registry1 = createRegistry();
		registry1.install(createCodingToolsExtension({ cwd: workspaceDir }));
		const harness1 = await Harness.open(
			storage1,
			{
				models: slowBundle.models,
				registry: registry1,
			},
			ctx,
		);
		const root1 = await harness1.root(
			{ agent: { model: slowBundle.modelRef } },
			ctx,
		);
		const firstSub = await root1.submit(
			{ type: "input", content: secretUserText, requestId: "req-upgrade-v2" },
			ctx,
		);

		// 等待 TurnTask 派生出 GenerationTask 并进入 running 后模拟中断退出。
		while (true) {
			const tasks = await harness1.session.commit((tx) => tx.tasks(), ctx);
			if (
				tasks.some((t) => t.kind === "pi.generation" && t.status === "running")
			) {
				break;
			}
			await new Promise((r) => setTimeout(r, 5));
		}
		await harness1.close(ctx);

		// 阶段 2：以 readOnly: true 打开同一 SQLite 文件，只读检视现场并确认拒绝写入。
		const roStorage = await openNodeSqliteStorage(dbPath, { readOnly: true });
		const roSession = await Session.open(roStorage, ctx);
		const inspectCommitBeforeResume = roSession.commitNumber;
		const roTasks = await roSession.commit((tx) => tx.tasks(), ctx);
		const inspectPendingTasks = roTasks.filter(
			(t) =>
				t.status === "runnable" ||
				t.status === "running" ||
				t.status === "waiting",
		).length;

		let readOnlyRejectedWrite = false;
		try {
			await roSession.commit(
				(tx) => tx.createConversation({ id: "should-fail" }),
				ctx,
			);
		} catch {
			readOnlyRejectedWrite = true;
		}
		await roSession.close(ctx);

		// 阶段 3：重开可写 SQLite 并接入 InMemoryTelemetryContext，自动 resume() 续跑完成。
		const telemetry = new InMemoryTelemetryContext();
		const resumeBundle = createScriptedModels(
			[
				{
					thinking:
						"进程重启后从断点恢复，先读取 src/version.ts 确认当前版本号。",
					toolCalls: [
						{
							type: "toolCall",
							id: "call_read_ver",
							name: "read",
							arguments: { path: versionRel },
						},
					],
				},
				{
					thinking: "已确认当前为 0.1.0，调用 edit 升级为 0.2.0。",
					toolCalls: [
						{
							type: "toolCall",
							id: "call_edit_ver",
							name: "edit",
							arguments: {
								path: versionRel,
								oldText: 'export const APP_VERSION = "0.1.0";',
								newText: 'export const APP_VERSION = "0.2.0";',
							},
						},
					],
				},
				{
					thinking: "版本号升级完成，汇报结果。",
					text: "已将 `src/version.ts` 中的 `APP_VERSION` 从 `0.1.0` 升级为 `0.2.0`。",
				},
			],
			{ defaultChunkDelayMs: 5 },
		);

		const storage2 = await openNodeSqliteStorage(dbPath);
		const registry2 = createRegistry();
		registry2.install(createCodingToolsExtension({ cwd: workspaceDir }));
		const harness2 = await Harness.open(
			storage2,
			{
				models: resumeBundle.models,
				registry: registry2,
				telemetry,
			},
			ctx,
		);
		const root2 = await harness2.root(
			{ agent: { model: resumeBundle.modelRef } },
			ctx,
		);

		// 使用相同的 requestId 再次提交：应跨重启幂等复用第一次的提交句柄。
		const dupSub = await root2.submit(
			{ type: "input", content: secretUserText, requestId: "req-upgrade-v2" },
			ctx,
		);
		const requestIdReusedAfterRestart =
			dupSub.reused && dupSub.id === firstSub.id;
		const settled = await dupSub.wait(ctx);
		if (settled.status !== "done") {
			throw new Error(`恢复后的提交未正常完成：${settled.status}`);
		}

		const entries = await root2.entries(ctx);
		const lastAssistant = [...entries]
			.reverse()
			.find((entry) => entry.type === AssistantEntry.type)?.data as
			| AssistantEntryData
			| undefined;

		const versionAfter = await readFile(join(workspaceDir, versionRel), "utf8");
		const versionDiff = formatLineDiff(versionRel, versionBefore, versionAfter);

		const { traces } = await telemetry.findTraces({});
		const storedSpans = traces.flatMap((trace) => trace.spans);
		const traceText = traces
			.map((trace) => renderTrace(trace.spans))
			.join("\n\n");
		const spanNames = storedSpans.map((s) => s.name);
		const spanAttributesJson = JSON.stringify(
			storedSpans.map((s) => s.attributes),
		);

		await harness2.close(ctx);

		return {
			dbPath,
			inspectCommitBeforeResume,
			inspectPendingTasks,
			readOnlyRejectedWrite,
			resumedAnswer: lastAssistant?.content ?? "",
			requestIdReusedAfterRestart,
			versionDiff,
			traceText,
			spanNames,
			spanAttributesJson,
		};
	} finally {
		await rm(workspaceDir, { recursive: true, force: true });
	}
}
