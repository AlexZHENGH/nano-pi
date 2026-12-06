import { BACKGROUND_CONTEXT } from "nano-chord/context";
import {
	AssistantEntry,
	ConversationBusy,
	createRegistry,
	Harness,
	MemoryStorage,
} from "nano-pi-durable";
import { expect, it } from "vitest";
import { createScriptedModels } from "../shared/models.ts";
import { runHarnessCodingDemo } from "./harness.ts";

it.skip("CodingTools 真实修改工作区文件并产出 diff，beforeTool 守卫拦截 .env 读取", async () => {
	const result = await runHarnessCodingDemo({ chunkDelayMs: 1 });

	expect(result.thinkingSeen).toBe(true);
	expect(result.configAfter).toContain("port: 8080,");
	expect(result.configDiff).toContain("-   port: 3000,");
	expect(result.configDiff).toContain("+   port: 8080,");

	const envResult = result.toolResults.find((item) =>
		item.content.includes(".env"),
	);
	expect(envResult?.isError).toBe(true);
	expect(envResult?.content).toContain("守卫拦截");
	expect(result.finalAnswer).toContain("8080");
});

it.skip("支持 requestId 幂等去重、whenBusy reject/steer 与 abort 中断", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const bundle = createScriptedModels(
		[
			{ text: "第一段慢速回复，用于制造忙碌窗口。", chunkDelayMs: 20 },
			{ text: "收到你的转向补充，已优先处理并发安全。", chunkDelayMs: 5 },
		],
		{ defaultChunkDelayMs: 20 },
	);

	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: bundle.models, registry: createRegistry() },
		ctx,
	);
	const root = await harness.root({ agent: { model: bundle.modelRef } }, ctx);

	const sub1 = await root.submit(
		{ type: "input", content: "先分析整体结构。", requestId: "req-1" },
		ctx,
	);
	// 相同 requestId 必须幂等复用已有提交，而非触发 ConversationBusy。
	const dup = await root.submit(
		{
			type: "input",
			content: "先分析整体结构。",
			requestId: "req-1",
			whenBusy: "reject",
		},
		ctx,
	);
	expect(dup.id).toBe(sub1.id);
	expect(dup.reused).toBe(true);

	// 忙碌期间新 requestId + whenBusy: "reject" 必须抛出 ConversationBusy。
	await expect(
		root.submit(
			{
				type: "input",
				content: "并发请求",
				requestId: "req-2",
				whenBusy: "reject",
			},
			ctx,
		),
	).rejects.toBeInstanceOf(ConversationBusy);

	// 忙碌期间使用 whenBusy: "steer" 注入转向指令，同一回合内自动衔接第二轮回复。
	const steered = await root.submit(
		{ type: "input", content: "请优先说明并发安全。", whenBusy: "steer" },
		ctx,
	);
	expect(steered.steered).toBe(true);

	const settled = await sub1.wait(ctx);
	expect(settled.status).toBe("done");
	const entries = await root.entries(ctx);
	const assistants = entries.filter(
		(entry) => entry.type === AssistantEntry.type,
	);
	expect(assistants).toHaveLength(2);

	// 再验证 abort() 中断长生成。
	const bundle2 = createScriptedModels([
		{ text: "一段很长很长的生成文本，会被主动中止。", chunkDelayMs: 40 },
	]);
	const harness2 = await Harness.open(
		new MemoryStorage(),
		{ models: bundle2.models, registry: createRegistry() },
		ctx,
	);
	const root2 = await harness2.root(
		{ agent: { model: bundle2.modelRef } },
		ctx,
	);
	const longSub = await root2.submit(
		{ type: "input", content: "开始长生成" },
		ctx,
	);
	await longSub.abort(ctx);
	expect((await longSub.wait(ctx)).status).toBe("aborted");

	await harness.close(ctx);
	await harness2.close(ctx);
});

it.skip("reset(handoff) 非破坏性重置上下文，历史条目仍完整保留在提交线中", async () => {
	const ctx = BACKGROUND_CONTEXT;
	let observedMessageCount = 0;
	let observedHandoff = "";
	const bundle = createScriptedModels((llmCtx, idx) => {
		if (idx === 1) {
			observedMessageCount = llmCtx.messages.length;
			observedHandoff = String(llmCtx.messages[0]?.content ?? "");
		}
		return {
			text: idx === 0 ? "第一阶段完成。" : "已基于交接摘要继续。",
			chunkDelayMs: 1,
		};
	});

	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: bundle.models, registry: createRegistry() },
		ctx,
	);
	const root = await harness.root({ agent: { model: bundle.modelRef } }, ctx);

	await (
		await root.submit({ type: "input", content: "第一阶段任务" }, ctx)
	).wait(ctx);
	await root.reset("前置结论：端口已改为 8080。", ctx);
	await (
		await root.submit({ type: "input", content: "第二阶段任务" }, ctx)
	).wait(ctx);

	// 重置后发给模型的消息只包含交接摘要 + 新问题，但提交线中仍保留全部历史条目。
	expect(observedMessageCount).toBe(2);
	expect(observedHandoff).toContain("端口已改为 8080");
	const allEntries = await root.entries(ctx);
	expect(allEntries.length).toBe(5);

	await harness.close(ctx);
});
