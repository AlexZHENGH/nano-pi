import { isChordError, sleep } from "nano-chord";
import { BACKGROUND_CONTEXT, withCancel } from "nano-chord/context";
import { describe, expect, it } from "vitest";
import {
	BuildJob,
	BuildRoom,
	Notes,
	runRemoteBuildExercise,
	runRemoteJobsDemo,
	Server,
} from "./remote-jobs.ts";

describe("nano-chord 跨进程链接、身份视图与作业", () => {
	it("基础原语：hostKind / remote / defineJob 描述符与 sleep() 上下文取消正常", async () => {
		expect(Server().hostKind).toBe("server");
		expect(Notes.kind).toBe("remote");
		expect(BuildRoom.ticks.operator.gives).toEqual(["trigger", "cancel"]);
		expect(BuildJob.concurrency).toBe(1);

		const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
		const waiting = sleep(500, context);
		cancel();
		await expect(waiting).rejects.toSatisfy((err: unknown) =>
			isChordError(err, "canceled"),
		);
	});

	it.skip("对照验收：Notes 按 Principal 裁剪权限并跨 Link 同步，ShellJob 支持去重、单并发与中止", async () => {
		const result = await runRemoteJobsDemo();

		expect(result.ownerGranted).toContain("author");
		expect(result.ownerGranted).toContain("add");
		expect(result.ownerGranted).toContain("authored");
		expect(result.guestGranted).toEqual([]);
		expect(result.guestCanAdd).toBe(false);
		expect(result.guestNotes).toEqual([{ text: "hello chord" }]);
		expect(result.dedupedSameId).toBe(true);
		expect(result.secondRefused).toBe(true);
		expect(result.shellEntries).toHaveLength(2);
		expect(result.shellEntries[0]).toBe("test: done (3 steps)");
		expect(result.shellEntries[1]).toMatch(/^watch: aborted \(\d+ steps\)$/);
	});

	it.skip("对照验收：runRemoteBuildExercise 验证权限裁剪、幂等去重、跨链接同步与任务中止收尾", async () => {
		const result = await runRemoteBuildExercise();

		expect(result.guestCanTrigger).toBe(false);
		expect(result.dedupedSameId).toBe(true);
		expect(result.guestLogs).toHaveLength(2);
		expect(result.guestLogs[0]).toBe("web: done (2)");
		expect(result.guestLogs[1]).toMatch(/^cli: aborted \(\d+\)$/);
	});
});
