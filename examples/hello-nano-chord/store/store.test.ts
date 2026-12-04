import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createHost,
	defineFacet,
	isChordError,
	openStore,
	sqliteBackend,
} from "nano-chord";
import { BACKGROUND_CONTEXT } from "nano-chord/context";
import { openNodeSqliteDatabase } from "nano-chord/sqlite/node";
import { describe, expect, it } from "vitest";
import {
	AuditEntriesTable,
	AuditJournal,
	createAuditFacet,
	EditsTable,
	Notebook,
	runStoreDemo,
	TagsDoc,
} from "./store.ts";

describe("nano-chord SQLite 持久化存储与结构化表", () => {
	it("基础原语：openStore 初始化元数据表、DDL 自动建表与缺少 store 校验", async () => {
		const db = await openNodeSqliteDatabase(":memory:");
		const store = await openStore(sqliteBackend(db), BACKGROUND_CONTEXT);
		try {
			const metaTables = db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'chord_doc_%' ORDER BY name",
				)
				.all()
				.map((r) => r.name);
			expect(metaTables).toEqual(["chord_doc_base", "chord_doc_deltas"]);

			const host = createHost({ store });
			await host.load(
				[{ name: "@example/audit", facet: createAuditFacet() }],
				BACKGROUND_CONTEXT,
			);
			const tables = db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
				)
				.all(AuditEntriesTable.name);
			expect(tables).toHaveLength(1);
			await host.close(BACKGROUND_CONTEXT);
		} finally {
			await store.close(BACKGROUND_CONTEXT);
		}

		// 未配置 store 时声明持久化文档应抛出 ChordError("invalid")。
		const memHost = createHost();
		try {
			await expect(
				memHost.load(
					[
						{
							name: "@example/no-store",
							facet: defineFacet((h) => {
								h.serve(Notebook, (_, self) => ({
									tags: self.document(TagsDoc),
									write: async () => null,
									read: async () => "",
								}));
							}),
						},
					],
					BACKGROUND_CONTEXT,
				),
			).rejects.toSatisfy((err: unknown) => isChordError(err, "invalid"));
		} finally {
			await memHost.close(BACKGROUND_CONTEXT);
		}

		expect(EditsTable.key).toEqual(["id"]);
	});

	it.skip("对照验收：Notebook 持久化文档与检查点跨宿主重启恢复，History 表支持原子更新与游标分页", async () => {
		const result = await runStoreDemo();

		expect(result.restoredTags).toEqual(["home", "work"]);
		expect(result.restoredNote).toBe("演示 SQLite Store");
		expect(result.e1Hits).toBe(2);
		expect(result.firstPageIds).toEqual(["e3"]);
		expect(result.secondPageIds).toEqual(["e1"]);
		expect(result.finishedCount).toBe(3);
	});

	it.skip("对照验收：AuditJournal 文档与表同事务原子提交、异常回滚与关闭重启后完整恢复", async () => {
		const dir = await mkdtemp(join(tmpdir(), "nano-chord-audit-test-"));
		const dbPath = join(dir, "audit.db");

		try {
			// 第一轮：写入 4 条记录、验证一次失败事务完整回滚、再批量标记 auth 为已审并关闭。
			const store1 = await openStore(
				sqliteBackend(await openNodeSqliteDatabase(dbPath)),
				BACKGROUND_CONTEXT,
			);
			const host1 = createHost({ store: store1 });
			try {
				await host1.load(
					[{ name: "@example/audit-journal", facet: createAuditFacet() }],
					BACKGROUND_CONTEXT,
				);
				const journal = await host1.get(AuditJournal, {}, BACKGROUND_CONTEXT);
				await journal.append(
					{ id: "a1", category: "auth", seq: 1 },
					BACKGROUND_CONTEXT,
				);
				await journal.append(
					{ id: "a2", category: "billing", seq: 2 },
					BACKGROUND_CONTEXT,
				);

				// 中途抛错的事务：文档 total 与表行都不得提交。
				await expect(
					journal.appendThenFail(
						{ id: "bad", category: "auth", seq: 99 },
						BACKGROUND_CONTEXT,
					),
				).rejects.toThrow("模拟事务中途失败");
				expect(journal.summary.value.total).toBe(2);

				await journal.append(
					{ id: "a3", category: "auth", seq: 3 },
					BACKGROUND_CONTEXT,
				);
				await journal.append(
					{ id: "a4", category: "billing", seq: 4 },
					BACKGROUND_CONTEXT,
				);
				await journal.markReviewed("auth", BACKGROUND_CONTEXT);
				journal.release();
			} finally {
				await host1.close(BACKGROUND_CONTEXT);
				await store1.close(BACKGROUND_CONTEXT);
			}

			// 第二轮：重建宿主验证 summary.total、游标分页与已审计数完整恢复。
			const store2 = await openStore(
				sqliteBackend(await openNodeSqliteDatabase(dbPath)),
				BACKGROUND_CONTEXT,
			);
			const host2 = createHost({ store: store2 });
			try {
				await host2.load(
					[{ name: "@example/audit-journal", facet: createAuditFacet() }],
					BACKGROUND_CONTEXT,
				);
				const journal = await host2.get(AuditJournal, {}, BACKGROUND_CONTEXT);
				expect(journal.summary.value.total).toBe(4);

				const page1 = await journal.pendingPage(
					{ limit: 1 },
					BACKGROUND_CONTEXT,
				);
				expect(page1.ids).toEqual(["a4"]);
				expect(page1.next).toBeTruthy();

				const page2 = await journal.pendingPage(
					{ limit: 1, after: page1.next },
					BACKGROUND_CONTEXT,
				);
				expect(page2.ids).toEqual(["a2"]);
				expect(page2.next).toBeUndefined();

				expect(await journal.reviewedCount({}, BACKGROUND_CONTEXT)).toBe(2);
				journal.release();
			} finally {
				await host2.close(BACKGROUND_CONTEXT);
				await store2.close(BACKGROUND_CONTEXT);
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
