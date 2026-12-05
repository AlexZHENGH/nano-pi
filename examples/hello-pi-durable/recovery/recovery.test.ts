import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runBusyControlExercise, runSqliteRecoveryDemo } from "./recovery.ts";

describe("pi-durable SQLite 持久化恢复与忙碌控制", () => {
	it("关闭中断后通过 readOnly 检查磁盘挂起任务，重开验证 requestId 幂等并 resume 续跑完成", async () => {
		const dir = await mkdtemp(join(tmpdir(), "nano-pi-durable-recovery-"));
		const dbPath = join(dir, "session.sqlite");
		try {
			const result = await runSqliteRecoveryDemo({ dbPath });

			expect(result.mode).toBe("faux");
			expect(result.pendingTasksBeforeResume).toBeGreaterThanOrEqual(1);
			expect(result.pendingSubmissionsBeforeResume).toBeGreaterThanOrEqual(1);
			expect(result.deduplicatedSameId).toBe(true);
			expect(result.resumedAnswer).toContain("青岛");
			expect(result.totalEntries).toBe(2);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it.skip("忙碌期间正确执行 reject / steer / abort 撤回，且 reset() 切出新上下文同时保留完整历史", async () => {
		const result = await runBusyControlExercise();

		expect(result.rejectedBusy).toBe(true);
		expect(result.withdrawStatus).toBe("aborted");
		expect(result.steerAnswer).toContain("高铁");
		expect(result.resetHeadKind).toBe("pi.reset");
		expect(result.activeEntryCount).toBe(1);
		expect(result.totalHistoryEntries).toBe(5);
	});
});
