import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHost, openStore, sqliteBackend } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { describe, expect, it } from "vitest";
import {
	AuditJournal,
	createAuditFacet,
	runAuditRestartExercise,
	runStoreDemo,
} from "./store.ts";

describe("Chord SQLite 存储与持久化恢复", () => {
	it("示范流程：持久化文档跨宿主重启恢复，Edits 表支持原子更新与游标分页", async () => {
		const result = await runStoreDemo();

		expect(result.restoredTags).toEqual(["home", "work"]);
		expect(result.restoredNote).toBe("演示 SQLite Store");
		expect(result.e1Hits).toBe(2);
		expect(result.firstPageIds).toEqual(["e3"]);
		expect(result.secondPageIds).toEqual(["e1"]);
		expect(result.finishedCount).toBe(3);
	});

	it.skip("练习验收：AuditJournal 在同一事务中写入文档与表，并支持批量更新与游标分页", async () => {
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(":memory:")),
			BACKGROUND_CONTEXT,
		);
		const host = createHost({
			store,
			onError: (error) => {
				throw error;
			},
		});

		try {
			await host.load(
				[{ name: "@example/audit-journal", facet: createAuditFacet() }],
				BACKGROUND_CONTEXT,
			);
			const journal = await host.get(AuditJournal, {}, BACKGROUND_CONTEXT);

			await journal.append(
				{ id: "a1", category: "auth", seq: 1 },
				BACKGROUND_CONTEXT,
			);
			await journal.append(
				{ id: "a2", category: "billing", seq: 2 },
				BACKGROUND_CONTEXT,
			);
			await journal.append(
				{ id: "a3", category: "billing", seq: 3 },
				BACKGROUND_CONTEXT,
			);
			expect(journal.summary.value.total).toBe(3);

			await journal.markReviewed("auth", BACKGROUND_CONTEXT);
			expect(await journal.reviewedCount({}, BACKGROUND_CONTEXT)).toBe(1);

			const page1 = await journal.pendingPage({ limit: 1 }, BACKGROUND_CONTEXT);
			expect(page1.ids).toEqual(["a3"]);
			expect(page1.next).toBeTruthy();

			const page2 = await journal.pendingPage(
				{ limit: 1, after: page1.next },
				BACKGROUND_CONTEXT,
			);
			expect(page2.ids).toEqual(["a2"]);

			journal.release();
		} finally {
			await host.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
		}
	});

	it.skip("练习验收：关闭并重建宿主后，AuditJournal 的持久化文档与表数据完整恢复", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-audit-test-"));
		try {
			const result = await runAuditRestartExercise(join(dir, "audit.db"));

			expect(result.restoredTotal).toBe(4);
			expect(result.firstPageIds).toEqual(["a4"]);
			expect(result.secondPageIds).toEqual(["a2"]);
			expect(result.reviewedCount).toBe(2);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
