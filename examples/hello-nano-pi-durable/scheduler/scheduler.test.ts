import { BACKGROUND_CONTEXT } from "nano-chord/context";
import { defineTask, MemoryStorage, Scheduler, Session } from "nano-pi-durable";
import { expect, it } from "vitest";
import {
	CheckStepTask,
	ReleaseCheckTask,
	runSchedulerDemo,
} from "./scheduler.ts";

it.skip("allSettled 并发执行子任务并在全部终结后自动唤醒父任务聚合结果", async () => {
	const result = await runSchedulerDemo();

	expect(result.report.release).toBe("v0.15.2");
	expect(result.report.passed).toHaveLength(3);
	expect(result.report.failed).toEqual([]);
	expect(result.report.cancelled).toEqual([]);
	expect(result.graphSnapshots.length).toBeGreaterThanOrEqual(2);
});

it.skip("anySettled 胜出与主动 cancel() 都会沿 ownership 级联取消未终结后代任务", async () => {
	const result = await runSchedulerDemo();
	expect(result.raceWinner).toBe("mirror-fast");
	expect(result.raceChildStatuses["mirror-fast"]).toBe("completed");
	expect(result.raceChildStatuses["mirror-slow"]).toBe("cancelled");

	// 再验证两层嵌套（父 -> 子 -> 孙）在主动取消根节点时的多层级联取消。
	const ctx = BACKGROUND_CONTEXT;
	const storage = new MemoryStorage();
	const session = await Session.open(storage, ctx);
	const scheduler = new Scheduler(session);

	const GrandChildTask = defineTask<null, null, string>("grand.child", {
		initialPhase: "hold",
		phases: {
			async hold(_task, runtime) {
				await new Promise<void>((resolve) => {
					runtime.signal.addEventListener("abort", () => resolve(), {
						once: true,
					});
				});
				return { kind: "complete", output: "done" };
			},
		},
	});

	const MidTask = defineTask<null, null, string>("mid.parent", {
		initialPhase: "spawn",
		phases: {
			async spawn(_task, runtime) {
				const grand = await runtime.commit((tx) =>
					tx.spawnTask(GrandChildTask, null, {
						id: "grand-1",
						ownership: { kind: "task", taskId: runtime.taskId },
					}),
				);
				return {
					kind: "wait",
					phase: "finish",
					wait: { kind: "allSettled", taskIds: [grand.id] },
				};
			},
			finish() {
				return { kind: "complete", output: "ok" };
			},
		},
	});

	scheduler.register(GrandChildTask).register(MidTask);
	const root = await scheduler.spawn(
		defineTask<null, null, string>("top.root", {
			initialPhase: "spawn",
			phases: {
				async spawn(_task, runtime) {
					const mid = await runtime.commit((tx) =>
						tx.spawnTask(MidTask, null, {
							id: "mid-1",
							ownership: { kind: "task", taskId: runtime.taskId },
						}),
					);
					return {
						kind: "wait",
						phase: "finish",
						wait: { kind: "allSettled", taskIds: [mid.id] },
					};
				},
				finish() {
					return { kind: "complete", output: "ok" };
				},
			},
		}),
		null,
		{ id: "top-1" },
		ctx,
	);

	// 等待孙任务真正进入运行态后再取消顶层父任务。
	while (true) {
		const grand = await session.commit((tx) => tx.task("grand-1"), ctx);
		if (grand?.status === "running") break;
		await new Promise((r) => setTimeout(r, 5));
	}

	const cancelled = await scheduler.cancel(root.id, ctx);
	expect(cancelled).toEqual(["top-1", "mid-1", "grand-1"]);

	const states = await session.commit(
		(tx) => ({
			top: tx.task("top-1")?.status,
			mid: tx.task("mid-1")?.status,
			grand: tx.task("grand-1")?.status,
		}),
		ctx,
	);
	expect(states).toEqual({
		top: "cancelled",
		mid: "cancelled",
		grand: "cancelled",
	});

	await scheduler.close();
	await session.close(ctx);
});

it.skip("中途关闭后重开同一存储并调用 resume() 可从断点续跑直至完成", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const storage = new MemoryStorage();

	// 第一次运行：派发巡检任务后立即在子任务执行中途关闭调度器。
	const session1 = await Session.open(storage, ctx);
	const scheduler1 = new Scheduler(session1);
	scheduler1.register(CheckStepTask).register(ReleaseCheckTask);

	const root = await scheduler1.spawn(
		ReleaseCheckTask,
		{
			release: "v0.15.2-resume",
			steps: [
				{ name: "format", delayMs: 15 },
				{ name: "typecheck", delayMs: 40 },
			],
		},
		{ id: "resume-root" },
		ctx,
	);

	// 等父任务进入 waiting（子任务已落盘）后模拟进程退出。
	while (true) {
		const current = await session1.commit((tx) => tx.task(root.id), ctx);
		if (current?.status === "waiting") break;
		await new Promise((r) => setTimeout(r, 5));
	}
	await scheduler1.close();
	await session1.close(ctx);

	// 第二次重开：从同一 MemoryStorage 加载并 resume()，重置 running 子任务并续跑完成。
	const session2 = await Session.open(storage, ctx);
	const scheduler2 = new Scheduler(session2);
	scheduler2.register(CheckStepTask).register(ReleaseCheckTask);
	await scheduler2.resume(ctx);

	const finalRoot = await scheduler2.waitForTask(root.id, ctx);
	expect(finalRoot.status).toBe("completed");
	expect((finalRoot.output as { passed: string[] }).passed).toHaveLength(2);

	await scheduler2.close();
	await session2.close(ctx);
});
