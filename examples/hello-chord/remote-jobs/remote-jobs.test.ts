import { createHost, memoryLinkPair } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it } from "vitest";
import {
	type AppPrincipal,
	BuildRoom,
	createBuildFacet,
	runRemoteBuildExercise,
	runRemoteJobsDemo,
	Server,
} from "./remote-jobs.ts";

describe("Chord 跨进程链接、身份视图与作业", () => {
	it("示范流程：Notes 按 Principal 裁剪权限并跨 Link 同步，ShellJob 支持去重、单并发与中止", async () => {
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

	it.skip("练习验收：BuildRoom 仅向 owner 授予 operator 权限，guest 只读且无 trigger/cancel", async () => {
		const server = createHost<AppPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			onError: (error) => {
				throw error;
			},
		});
		const ownerHost = createHost<AppPrincipal>({
			onError: (error) => {
				throw error;
			},
		});
		const guestHost = createHost<AppPrincipal>({
			onError: (error) => {
				throw error;
			},
		});

		try {
			await server.load(
				[{ name: "@example/build-runner", facet: createBuildFacet() }],
				BACKGROUND_CONTEXT,
			);

			const [ownerUp, ownerDown] = memoryLinkPair();
			server.accept(
				ownerUp,
				{ principal: { kind: "owner" } },
				BACKGROUND_CONTEXT,
			);
			ownerHost.connect(
				ownerDown,
				{ principal: { kind: "server" } },
				BACKGROUND_CONTEXT,
			);
			await ownerHost.load([], BACKGROUND_CONTEXT);

			const [guestUp, guestDown] = memoryLinkPair();
			server.accept(
				guestUp,
				{ principal: { kind: "guest", session: "G1" } },
				BACKGROUND_CONTEXT,
			);
			guestHost.connect(
				guestDown,
				{ principal: { kind: "server" } },
				BACKGROUND_CONTEXT,
			);
			await guestHost.load([], BACKGROUND_CONTEXT);

			const ownerRoom = await ownerHost.get(BuildRoom, {}, BACKGROUND_CONTEXT);
			const guestRoom = await guestHost.get(BuildRoom, {}, BACKGROUND_CONTEXT);

			expect([...ownerRoom.granted]).toContain("operator");
			expect([...ownerRoom.granted]).toContain("trigger");
			expect([...ownerRoom.granted]).toContain("cancel");
			expect(ownerRoom.trigger).toBeTypeOf("function");
			expect(ownerRoom.cancel).toBeTypeOf("function");

			expect([...guestRoom.granted]).toEqual([]);
			expect(guestRoom.trigger).toBeUndefined();
			expect(guestRoom.cancel).toBeUndefined();

			ownerRoom.release();
			guestRoom.release();
		} finally {
			await ownerHost.close(BACKGROUND_CONTEXT);
			await guestHost.close(BACKGROUND_CONTEXT);
			await server.close(BACKGROUND_CONTEXT);
		}
	});

	it.skip("练习验收：runRemoteBuildExercise 验证幂等去重、跨链接同步与任务中止收尾", async () => {
		const result = await runRemoteBuildExercise();

		expect(result.guestCanTrigger).toBe(false);
		expect(result.dedupedSameId).toBe(true);
		expect(result.guestLogs).toHaveLength(2);
		expect(result.guestLogs[0]).toBe("web: done (2)");
		expect(result.guestLogs[1]).toMatch(/^cli: aborted \(\d+\)$/);
	});
});
