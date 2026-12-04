import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	add,
	arr,
	bool,
	createHost,
	defineDocument,
	defineFacet,
	defineTable,
	eq,
	int,
	local,
	method,
	obj,
	openStore,
	opt,
	prefix,
	query,
	sqliteBackend,
	str,
} from "@earendil-works/chord";
import {
	BACKGROUND_CONTEXT,
	type Context,
} from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";

// ============================================================================
// 示范部分：Notebook（持久化文档 + 检查点）与 History（SQLite 表 + 游标分页）
// ============================================================================

/** 持久化单例标签文档：每累积 20 次增量变更写入一份完整基础快照（checkpoint）。 */
export const TagsDoc = defineDocument("tags", {
	schema: obj({ tags: arr(str()) }),
	version: 1,
	initial: () => ({ tags: [] }),
	persist: true,
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 20,
});

/** 持久化按键笔记文档：按需从 SQLite 加载单个键，并在事务提交时落盘。 */
export const NotesDoc = defineDocument("notes", {
	schema: obj({ body: str() }),
	version: 1,
	initial: () => ({ body: "" }),
	keyed: true,
	persist: true,
	checkpointWhen: () => false,
});

/**
 * 持久化笔记本合约（示范用）。
 *
 * 持久化文档与结构化表需要稳定的对象身份，因此必须使用空 `params` 的 `local()` 合约。
 */
export const Notebook = local("example.notebook", {
	version: 1,
	params: {},
	members: {
		tags: obj({ tags: arr(str()) }),
		write: method(obj({ id: str(), body: str(), tag: str() })),
		read: method(str(), str()),
	},
});

/** 编辑历史表（示范用）：带主键 `id` 与二级索引 `by_path`，支持原子更新与游标分页。 */
export const EditsTable = defineTable("edits", {
	version: 1,
	columns: {
		id: str(),
		path: str(),
		at: int(),
		hits: int({ default: 0 }),
		done: bool({ default: false }),
		note: opt(str()),
	},
	key: ["id"],
	indexes: { by_path: ["path", "at"] },
});

/** 编辑历史合约（示范用）。 */
export const History = local("example.history", {
	version: 1,
	params: {},
	members: {
		record: method(obj({ id: str(), path: str(), at: int() })),
		hit: method(str()),
		finish: method(str()),
		hits: method(str(), int()),
		open: method(
			obj({ after: opt(str()) }),
			obj({ ids: arr(str()), next: opt(str()) }),
		),
		finished: method(obj({}), int()),
	},
});

/** 示范流程的结构化运行结果。 */
export type StoreDemoResult = {
	/** 销毁首个宿主、用同一 SQLite 文件重建新宿主后恢复的标签列表。 */
	restoredTags: string[];
	/** 重建新宿主后读出的按键笔记内容。 */
	restoredNote: string;
	/** `tx.update` 累加后 `e1` 的命中次数。 */
	e1Hits: number;
	/** 未完成编辑的第 1 页 ID 列表（按 `at` 降序，每页 1 条）。 */
	firstPageIds: string[];
	/** 通过不透明游标 `after` 翻出的第 2 页 ID 列表。 */
	secondPageIds: string[];
	/** `tx.updateWhere` 批量标记后已完成的记录总数。 */
	finishedCount: number;
};

/**
 * 创建注册 `Notebook` 与 `History` 的示范切面。
 */
export function createStoreDemoFacet() {
	return defineFacet((host) => {
		host.serve(Notebook, (_, self) => {
			const tags = self.document(TagsDoc);
			const notes = self.document(NotesDoc);

			return {
				tags,
				write: async ({ id, body, tag }, ctx) => {
					await self.tx(async (tx) => {
						(await tx.draft(notes, id)).body = body;
						const draft = await tx.draft(tags);
						if (!draft.tags.includes(tag)) draft.tags.push(tag);
					}, ctx);
					return null;
				},
				read: async (id, ctx) => (await notes.get(id, ctx))?.body ?? "(无内容)",
			};
		});

		host.serve(History, (_, self) => {
			const edits = self.table(EditsTable);
			// 预构建不可变查询：筛选未完成行，按 at 降序排列（主键 id 自动作为平局排序键）。
			const openQuery = query(EditsTable)
				.where((e) => eq(e.done, false))
				.orderBy((e) => e.at, "desc");

			return {
				record: async (row, ctx) => {
					await self.tx(async (tx) => tx.put(edits, row), ctx);
					return null;
				},
				hit: async (id, ctx) => {
					await self.tx(
						async (tx) =>
							tx.update(edits, { id }, (e) => ({ hits: add(e.hits, 1) })),
						ctx,
					);
					return null;
				},
				finish: async (pathPrefix, ctx) => {
					await self.tx(
						async (tx) =>
							tx.updateWhere(edits, (e) => prefix(e.path, pathPrefix), {
								done: true,
							}),
						ctx,
					);
					return null;
				},
				hits: async (id, ctx) => (await edits.get({ id }, ctx))?.hits ?? 0,
				open: async ({ after }, ctx) => {
					const page = await edits.page(
						openQuery,
						1,
						ctx,
						after === undefined ? {} : { after },
					);
					return {
						ids: page.items.map((row) => row.id),
						...(page.next === undefined ? {} : { next: page.next }),
					};
				},
				finished: async (_, ctx) =>
					edits.count(
						query(EditsTable).where((e) => eq(e.done, true)),
						ctx,
					),
			};
		});
	});
}

/**
 * 运行完整的 SQLite 持久化文档重启恢复与表游标分页示范。
 */
export async function runStoreDemo(
	context: Context = BACKGROUND_CONTEXT,
): Promise<StoreDemoResult> {
	const dir = await mkdtemp(join(tmpdir(), "chord-store-demo-"));
	const dbPath = join(dir, "demo.db");

	try {
		// 第一轮：打开 SQLite Store 与首个宿主，写入持久化文档和表行后彻底关闭。
		const store1 = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(dbPath)),
			context,
		);
		const host1 = createHost({
			store: store1,
			onError: (error) => {
				throw error;
			},
		});
		try {
			await host1.load(
				[{ name: "@example/store-demo", facet: createStoreDemoFacet() }],
				context,
			);
			const notebook = await host1.get(Notebook, {}, context);
			await notebook.write(
				{ id: "groceries", body: "燕麦奶", tag: "home" },
				context,
			);
			await notebook.write(
				{ id: "standup", body: "演示 SQLite Store", tag: "work" },
				context,
			);
			notebook.release();

			const history = await host1.get(History, {}, context);
			for (let i = 0; i < 5; i++) {
				await history.record(
					{
						id: `e${i}`,
						path: `src/${i % 2 === 0 ? "a" : "b"}.ts`,
						at: i,
					},
					context,
				);
			}
			await history.hit("e1", context);
			await history.hit("e1", context);
			await history.finish("src/a", context);
			history.release();
		} finally {
			await host1.close(context);
			await store1.close(context);
		}

		// 第二轮：使用同一个 SQLite 文件创建全新宿主，验证持久化文档与表数据自动恢复。
		const store2 = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(dbPath)),
			context,
		);
		const host2 = createHost({
			store: store2,
			onError: (error) => {
				throw error;
			},
		});
		try {
			await host2.load(
				[{ name: "@example/store-demo", facet: createStoreDemoFacet() }],
				context,
			);
			const notebook = await host2.get(Notebook, {}, context);
			const restoredTags = [...notebook.tags.value.tags];
			const restoredNote = await notebook.read("standup", context);
			notebook.release();

			const history = await host2.get(History, {}, context);
			const e1Hits = await history.hits("e1", context);
			const page1 = await history.open({}, context);
			const page2 = await history.open({ after: page1.next }, context);
			const finishedCount = await history.finished({}, context);
			history.release();

			return {
				restoredTags,
				restoredNote,
				e1Hits,
				firstPageIds: page1.ids,
				secondPageIds: page2.ids,
				finishedCount,
			};
		} finally {
			await host2.close(context);
			await store2.close(context);
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

// ============================================================================
// 练习部分：AuditJournal（文档与表同事务写入 + 游标分页 + 重启恢复）
// ============================================================================

/** 持久化审计摘要文档（练习用）：记录总写入次数，每 10 次增量触发一次检查点。 */
export const AuditSummaryDoc = defineDocument("audit-summary", {
	schema: obj({ total: int() }),
	version: 1,
	initial: () => ({ total: 0 }),
	persist: true,
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 10,
});

/** 审计条目表（练习用）：带二级索引 `by_category`。 */
export const AuditEntriesTable = defineTable("audit_entries", {
	version: 1,
	columns: {
		id: str(),
		category: str(),
		seq: int(),
		reviewed: bool({ default: false }),
	},
	key: ["id"],
	indexes: { by_category: ["category", "seq"] },
});

/** 审计日志合约（练习用）。 */
export const AuditJournal = local("example.audit-journal", {
	version: 1,
	params: {},
	members: {
		summary: obj({ total: int() }),
		append: method(obj({ id: str(), category: str(), seq: int() })),
		markReviewed: method(str()),
		pendingPage: method(
			obj({ after: opt(str()), limit: int() }),
			obj({ ids: arr(str()), next: opt(str()) }),
		),
		reviewedCount: method(obj({}), int()),
	},
});

/** 练习流程（AuditJournal）的结构化运行结果。 */
export type AuditRestartExerciseResult = {
	/** 重启新宿主后恢复的 `summary.total`。 */
	restoredTotal: number;
	/** 重启后未审记录的第 1 页 ID 列表（按 `seq` 降序）。 */
	firstPageIds: string[];
	/** 通过游标翻出的第 2 页 ID 列表。 */
	secondPageIds: string[];
	/** 重启后已审记录总数。 */
	reviewedCount: number;
};

/**
 * 创建注册 `AuditJournal` 的练习切面。
 */
export function createAuditFacet() {
	return defineFacet((host) => {
		// 注册 AuditJournal 工厂：
		// 1. 领取持久化文档 `self.document(AuditSummaryDoc)` 与表 `self.table(AuditEntriesTable)`；
		// 2. 构建未审查询：筛选 `eq(e.reviewed, false)` 并按 `e.seq` 降序排列；
		// 3. `append(row, ctx)`：在**同一笔 `self.tx()`** 中执行 `tx.put(entries, row)`
		//    并将 `(await tx.draft(summary)).total += 1`；
		// 4. `markReviewed(category, ctx)`：在 `self.tx()` 中调用 `tx.updateWhere()`
		//    把匹配 `eq(e.category, category)` 的行更新为 `{ reviewed: true }`；
		// 5. `pendingPage({ after, limit }, ctx)`：调用 `entries.page()` 返回 `{ ids, next }`；
		// 6. `reviewedCount(_, ctx)`：调用 `entries.count()` 统计 `eq(e.reviewed, true)` 的行数。
		host.serve(AuditJournal, (_, self) => {
			const summary = self.document(AuditSummaryDoc);
			const entries = self.table(AuditEntriesTable);
			const pendingQuery = query(AuditEntriesTable)
				.where((e) => eq(e.reviewed, false))
				.orderBy((e) => e.seq, "desc");

			return {
				summary,
				append: async (row, ctx) => {
					await self.tx(async (tx) => {
						tx.put(entries, row);
						(await tx.draft(summary)).total += 1;
					}, ctx);
					return null;
				},
				markReviewed: async (category, ctx) => {
					await self.tx(
						async (tx) =>
							tx.updateWhere(entries, (e) => eq(e.category, category), {
								reviewed: true,
							}),
						ctx,
					);
					return null;
				},
				pendingPage: async ({ after, limit }, ctx) => {
					const page = await entries.page(
						pendingQuery,
						limit,
						ctx,
						after === undefined ? {} : { after },
					);
					return {
						ids: page.items.map((row) => row.id),
						...(page.next === undefined ? {} : { next: page.next }),
					};
				},
				reviewedCount: async (_, ctx) =>
					entries.count(
						query(AuditEntriesTable).where((e) => eq(e.reviewed, true)),
						ctx,
					),
			};
		});
	});
}

/**
 * 在给定的 SQLite 文件路径上执行“写入并关闭 → 重建宿主验证恢复”的练习流程。
 */
export async function runAuditRestartExercise(
	dbPath: string,
	context: Context = BACKGROUND_CONTEXT,
): Promise<AuditRestartExerciseResult> {
	// 1. 第一轮：用 `dbPath` 打开 SQLite Store 与首个 Host，加载 `createAuditFacet()`，
	//    获取 AuditJournal 写入 4 条记录：
	//    `{ id: "a1", category: "auth", seq: 1 }`、`{ id: "a2", category: "billing", seq: 2 }`、
	//    `{ id: "a3", category: "auth", seq: 3 }`、`{ id: "a4", category: "billing", seq: 4 }`，
	//    再调用 `markReviewed("auth")`，最后释放引用并依次关闭 host 与 store；
	const store1 = await openStore(
		sqliteBackend(await openNodeSqliteDatabase(dbPath)),
		context,
	);
	const host1 = createHost({
		store: store1,
		onError: (error) => {
			throw error;
		},
	});
	try {
		await host1.load(
			[{ name: "@example/audit-journal", facet: createAuditFacet() }],
			context,
		);
		const journal = await host1.get(AuditJournal, {}, context);
		await journal.append({ id: "a1", category: "auth", seq: 1 }, context);
		await journal.append({ id: "a2", category: "billing", seq: 2 }, context);
		await journal.append({ id: "a3", category: "auth", seq: 3 }, context);
		await journal.append({ id: "a4", category: "billing", seq: 4 }, context);
		await journal.markReviewed("auth", context);
		journal.release();
	} finally {
		await host1.close(context);
		await store1.close(context);
	}

	// 2. 第二轮：用同一个 `dbPath` 打开新的 Store 与 Host，重新加载 `createAuditFacet()`，
	//    读取 `summary.value.total`，以 `limit: 1` 分两页拉取 `pendingPage`，
	//    读取 `reviewedCount({})`，释放引用并关闭 host 与 store 后返回结果。
	const store2 = await openStore(
		sqliteBackend(await openNodeSqliteDatabase(dbPath)),
		context,
	);
	const host2 = createHost({
		store: store2,
		onError: (error) => {
			throw error;
		},
	});
	try {
		await host2.load(
			[{ name: "@example/audit-journal", facet: createAuditFacet() }],
			context,
		);
		const journal = await host2.get(AuditJournal, {}, context);
		const restoredTotal = journal.summary.value.total;
		const page1 = await journal.pendingPage({ limit: 1 }, context);
		const page2 = await journal.pendingPage(
			{ limit: 1, after: page1.next },
			context,
		);
		const reviewedCount = await journal.reviewedCount({}, context);
		journal.release();

		return {
			restoredTotal,
			firstPageIds: page1.ids,
			secondPageIds: page2.ids,
			reviewedCount,
		};
	} finally {
		await host2.close(context);
		await store2.close(context);
	}
}
