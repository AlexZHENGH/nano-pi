import { BACKGROUND_CONTEXT } from "nano-chord/context";
import {
	CodemodeStoreDoc,
	createCodemodeExtension,
	createRegistry,
	Harness,
	MemoryStorage,
} from "nano-pi-durable";
import { expect, it } from "vitest";
import { createScriptedModels } from "../shared/models.ts";
import { runCodemodeAuditDemo } from "./codemode.ts";

it.skip("codemode 单次脚本批量扫描源码、受 beforeTool 守卫约束，并跨轮 load 持久化状态修复文件", async () => {
	const result = await runCodemodeAuditDemo({ chunkDelayMs: 1 });

	expect(result.executions).toHaveLength(2);
	// 第 1 次执行：3 次 read 成功，1 次 .env read 被守卫拦截抛错（status: "error"）。
	expect(result.executions[0]?.ok).toBe(true);
	expect(result.executions[0]?.calls).toEqual([
		{ name: "read", status: "ok" },
		{ name: "read", status: "ok" },
		{ name: "read", status: "ok" },
		{ name: "read", status: "error" },
	]);
	// 第 2 次执行：基于 load("audit") 调用 edit 修复 src/config.ts。
	expect(result.executions[1]?.ok).toBe(true);
	expect(result.executions[1]?.calls).toEqual([{ name: "edit", status: "ok" }]);
	// 5 次嵌套工具调用（4 次 read + 1 次 edit）全部作为归属于父 codemode 任务的持久化子 ToolTask 执行。
	expect(result.nestedToolTaskCount).toBe(5);

	const audit = result.persistedStore.audit as {
		scanned: number;
		todos: { path: string }[];
		envBlocked: string;
	};
	expect(audit.scanned).toBe(3);
	expect(audit.todos).toHaveLength(2);
	expect(audit.envBlocked).toContain("守卫拦截");
	expect(result.persistedStore.fixed).toEqual(["src/config.ts"]);

	expect(result.configAfter).toContain("port: 8080,");
	expect(result.configDiff).toContain(
		"-   port: 3000, // TODO: 生产环境改为 8080",
	);
	expect(result.configDiff).toContain("+   port: 8080,");
});

it.skip("codemode 脚本抛错时不污染 CodemodeStoreDoc，且对话分叉按 fork: asOf 继承 store", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const bundle = createScriptedModels(
		[
			{
				toolCalls: [
					{
						type: "toolCall",
						id: "c1",
						name: "codemode",
						arguments: { code: 'store("step", 1); return "saved";' },
					},
				],
			},
			{ text: "第一步已保存。" },
			{
				toolCalls: [
					{
						type: "toolCall",
						id: "c2",
						name: "codemode",
						arguments: { code: 'store("step", 999); throw new Error("boom");' },
					},
				],
			},
			{ text: "第二步失败，状态未受污染。" },
		],
		{ defaultChunkDelayMs: 1 },
	);

	const registry = createRegistry();
	registry.install(createCodemodeExtension(registry));

	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: bundle.models, registry },
		ctx,
	);
	const root = await harness.root({ agent: { model: bundle.modelRef } }, ctx);

	await (
		await root.submit({ type: "input", content: "写入 step=1" }, ctx)
	).wait(ctx);
	const forkCommit = harness.session.commitNumber;
	expect(
		await root.commit((tx) => tx.doc(CodemodeStoreDoc, root.id), ctx),
	).toEqual({ step: 1 });

	// 失败脚本里的 store("step", 999) 绝不能落盘。
	await (
		await root.submit({ type: "input", content: "执行会抛错的脚本" }, ctx)
	).wait(ctx);
	expect(
		await root.commit((tx) => tx.doc(CodemodeStoreDoc, root.id), ctx),
	).toEqual({ step: 1 });

	// 分叉对话按 forkCommit 继承 CodemodeStoreDoc。
	const branch = await root.fork(
		{ id: "codemode-branch", atCommit: forkCommit },
		ctx,
	);
	expect(
		await branch.commit((tx) => tx.doc(CodemodeStoreDoc, branch.id), ctx),
	).toEqual({
		step: 1,
	});

	await harness.close(ctx);
});
