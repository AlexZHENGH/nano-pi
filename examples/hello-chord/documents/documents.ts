import {
	arr,
	createHost,
	defineDocument,
	defineFacet,
	int,
	local,
	mapShared,
	method,
	obj,
	opt,
	str,
} from "@earendil-works/chord";
import {
	BACKGROUND_CONTEXT,
	type Context,
	withCancel,
} from "@earendil-works/chord/context";
import { applyImmutable, type Op, track } from "@earendil-works/chord/delta";

// ============================================================================
// 示范部分：TodoBoard（单例文档 + 按键文档 + 原子事务 + 派生 + 监听 + Delta）
// ============================================================================

/** 单例待办列表文档：每个对象仅有一份，未写入前自动使用 `initial()`。 */
export const TodosDoc = defineDocument("todos", {
	schema: obj({
		items: arr(obj({ id: int(), text: str() })),
		next: int(),
	}),
	version: 1,
	initial: () => ({ items: [], next: 1 }),
});

/** 按键备注文档：按字符串键存储多份备注，未写入的键读取为 `undefined`。 */
export const NotesDoc = defineDocument("notes", {
	schema: obj({ body: str() }),
	version: 1,
	initial: () => ({ body: "" }),
	keyed: true,
});

/** 待办看板合约（示范用）：对外暴露原始文档、派生标题列表与事务写入方法。 */
export const TodoBoard = local("example.todo-board", {
	version: 1,
	params: {},
	members: {
		todos: obj({
			items: arr(obj({ id: int(), text: str() })),
			next: int(),
		}),
		titles: arr(str()),
		count: int(),
		add: method(obj({ text: str(), note: opt(str()) }), int()),
		note: method(obj({ id: int() }), str()),
	},
});

/** 示范流程的结构化运行结果。 */
export type DocumentsDemoResult = {
	/** `mapShared` 实际计算过的标题条目日志（用于验证增量计算而非全量重算）。 */
	computedTitles: string[];
	/** 最终派生出的待办标题列表。 */
	titles: string[];
	/** 最终待办总数。 */
	count: number;
	/** 读取按键文档得到的备注文本。 */
	firstNote: string;
	/** 事务抛错后列表长度是否保持不变（验证回滚）。 */
	rolledBack: boolean;
	/** 普通监听器按顺序收到的增量差分批次。 */
	watchOps: Op[][];
	/** 慢监听器因背压折叠而收到的帧数（少于总提交次数）。 */
	slowFrameCount: number;
	/** 用独立 `track()` + `applyImmutable()` 重放出的不可变副本。 */
	deltaReplica: { output: string; count: number };
};

/**
 * 创建注册 `TodoBoard` 的示范切面。
 */
export function createTodoBoardFacet(computedTitles: string[]) {
	return defineFacet((host) => {
		host.serve(TodoBoard, (_, self) => {
			const todos = self.document(TodosDoc);
			const notes = self.document(NotesDoc);

			// mapShared 按条目对象引用缓存投影结果：追加新条目时，旧条目不会重新计算。
			const projectTitle = mapShared((item: { id: number; text: string }) => {
				computedTitles.push(item.text);
				return `#${item.id} ${item.text.slice(0, 12)}`;
			});

			return {
				todos,
				titles: self.derive([todos], ([t]) => projectTitle(t.items)),
				count: self.derive([todos], ([t]) => t.items.length),
				add: async ({ text, note }, ctx) => {
					// 跨两份文档的原子事务：校验失败抛出异常时，已修改的 draft 全部回滚。
					return self.tx(async (tx) => {
						const draft = await tx.draft(todos);
						const id = draft.next++;
						draft.items.push({ id, text });
						if (text.trim().length === 0) {
							throw new Error("待办标题不能为空");
						}
						if (note !== undefined) {
							(await tx.draft(notes, String(id))).body = note;
						}
						return id;
					}, ctx);
				},
				note: async ({ id }, ctx) =>
					(await notes.get(String(id), ctx))?.body ?? "(无备注)",
			};
		});
	});
}

/**
 * 运行完整的事务文档、增量派生、监听折叠与独立 Delta 追踪示范。
 */
export async function runDocumentsDemo(
	context: Context = BACKGROUND_CONTEXT,
): Promise<DocumentsDemoResult> {
	const computedTitles: string[] = [];
	const watchOps: Op[][] = [];
	let slowFrameCount = 0;

	const host = createHost({
		onError: (error) => {
			throw error;
		},
	});

	try {
		await host.load(
			[
				{
					name: "@example/todo-board",
					facet: createTodoBoardFacet(computedTitles),
				},
			],
			context,
		);
		const board = await host.get(TodoBoard, {}, context);

		// 使用可取消上下文监听 todos 文档的每次提交，记录差分 ops。
		const { context: watchCtx, cancel: cancelWatch } = withCancel(context);
		const watch = await board.todos.watch(watchCtx);
		watch.start(async (call) => {
			if (call.kind === "value") watchOps.push([...call.ops]);
		});

		// 慢监听器：处理一帧期间发生的多次提交会自动折叠为下一次回调。
		const { context: slowCtx, cancel: cancelSlow } = withCancel(context);
		const slow = await board.todos.watch(slowCtx);
		slow.start(async (call) => {
			if (call.kind !== "value") return;
			slowFrameCount++;
			await new Promise((resolve) => setTimeout(resolve, 25));
		});

		const firstId = await board.add(
			{ text: "学习 Chord 文档事务", note: "重点看回滚" },
			context,
		);
		// 让慢监听器先进入忙碌态，随后连续提交两次触发折叠。
		await new Promise((resolve) => setTimeout(resolve, 5));
		await board.add({ text: "理解 Delta 差分" }, context);
		await board.add({ text: "掌握 Watch 监听" }, context);

		// 故意触发一次空标题异常，验证事务原子回滚（不残留脏数据也不消耗 next）。
		let rolledBack = false;
		try {
			await board.add({ text: "   ", note: "不应写入" }, context);
		} catch {
			rolledBack = board.count.value === 3;
		}

		// 等待异步监听帧派发完毕，再显式取消监听。
		await new Promise((resolve) => setTimeout(resolve, 60));
		cancelWatch();
		cancelSlow();
		await watch.closed;
		await slow.closed;

		// 延迟读取派生视图：验证 mapShared 仅对每个新增条目计算一次。
		const titles = [...board.titles.value];
		const count = board.count.value;
		const firstNote = await board.note({ id: firstId }, context);

		board.release();

		// 独立使用 @earendil-works/chord/delta 追踪 JSON 变更并用 applyImmutable 重放副本。
		const tracker = track({ output: "", count: 0 });
		const change = tracker.beginChange();
		change.state.output += "ready\n";
		change.state.count += 1;
		const prepared = change.prepare();
		tracker.adopt(prepared);
		const deltaReplica = applyImmutable(prepared.base, prepared.ops);

		return {
			computedTitles,
			titles,
			count,
			firstNote,
			rolledBack,
			watchOps,
			slowFrameCount,
			deltaReplica,
		};
	} finally {
		await host.close(context);
	}
}

// ============================================================================
// 练习部分：BookmarkStore（预定义合约，动手完成事务、派生、监听与差分重放）
// ============================================================================

/** 单例书签列表文档（练习用）。 */
export const BookmarksDoc = defineDocument("bookmarks", {
	schema: obj({
		items: arr(obj({ id: int(), title: str(), tag: str() })),
		next: int(),
	}),
	version: 1,
	initial: () => ({ items: [], next: 1 }),
});

/** 按键书签详情文档（练习用），按书签 ID 存储 URL。 */
export const DetailsDoc = defineDocument("bookmark-details", {
	schema: obj({ url: str() }),
	version: 1,
	initial: () => ({ url: "" }),
	keyed: true,
});

/** 书签库合约（练习用）。 */
export const BookmarkStore = local("example.bookmark-store", {
	version: 1,
	params: {},
	members: {
		bookmarks: obj({
			items: arr(obj({ id: int(), title: str(), tag: str() })),
			next: int(),
		}),
		tags: arr(str()),
		count: int(),
		save: method(obj({ title: str(), tag: str(), url: str() }), int()),
		urlOf: method(obj({ id: int() }), str()),
	},
});

/** 练习流程（BookmarkStore）的结构化运行结果。 */
export type BookmarkExerciseResult = {
	/** 派生出的去重标签列表（按首次出现顺序）。 */
	tags: string[];
	/** 最终书签总数。 */
	count: number;
	/** 第一条书签对应的 URL（来自按键文档）。 */
	firstUrl: string;
	/** 非法 URL 触发异常后，事务是否完整回滚。 */
	rolledBack: boolean;
	/** `watch()` 收到的所有增量差分批次。 */
	opsBatches: Op[][];
	/** 从初始快照出发，依次 `applyImmutable()` 重放全部 `opsBatches` 得到的副本。 */
	replayed: {
		items: Array<{ id: number; title: string; tag: string }>;
		next: number;
	};
};

/**
 * 创建注册 `BookmarkStore` 的练习切面。
 */
export function createBookmarkFacet() {
	return defineFacet((host) => {
		// 注册 BookmarkStore 工厂：
		// 1. 通过 `self.document(BookmarksDoc)` 与 `self.document(DetailsDoc)` 获取文档句柄；
		// 2. 用 `self.derive()` 派生去重后的 `tags` 列表（`Array.from(new Set(...))`）与 `count`；
		// 3. 实现 `save({ title, tag, url }, ctx)`：在 `self.tx()` 中先写入 `bookmarks`，
		//    若 `!url.startsWith("https://")` 则抛出错误触发回滚，否则同时写入 `details` 按键文档并返回 `id`；
		// 4. 实现 `urlOf({ id }, ctx)`：读取按键文档，不存在时返回 `"(未找到)"`。
		host.serve(BookmarkStore, (_, self) => {
			const bookmarks = self.document(BookmarksDoc);
			const details = self.document(DetailsDoc);

			return {
				bookmarks,
				tags: self.derive([bookmarks], ([b]) =>
					Array.from(new Set(b.items.map((item) => item.tag))),
				),
				count: self.derive([bookmarks], ([b]) => b.items.length),
				save: async ({ title, tag, url }, ctx) => {
					return self.tx(async (tx) => {
						const draft = await tx.draft(bookmarks);
						const id = draft.next++;
						draft.items.push({ id, title, tag });
						if (!url.startsWith("https://")) {
							throw new Error("书签链接必须使用 https:// 协议");
						}
						(await tx.draft(details, String(id))).url = url;
						return id;
					}, ctx);
				},
				urlOf: async ({ id }, ctx) =>
					(await details.get(String(id), ctx))?.url ?? "(未找到)",
			};
		});
	});
}

/**
 * 运行 `BookmarkStore` 练习流程，验证原子事务回滚、派生视图、差分监听与 `applyImmutable` 重放。
 */
export async function runBookmarkExercise(
	context: Context = BACKGROUND_CONTEXT,
): Promise<BookmarkExerciseResult> {
	const host = createHost({
		onError: (error) => {
			throw error;
		},
	});

	try {
		await host.load(
			[{ name: "@example/bookmark-store", facet: createBookmarkFacet() }],
			context,
		);

		// 1. 获取 BookmarkStore 活引用并用 `withCancel(context)` 开启 `bookmarks.watch()`；
		//    记录初始快照 `let replayed = watch.value`，在监听器里把每帧的 `call.ops` 推入 `opsBatches`
		//    并用 `replayed = applyImmutable(replayed, call.ops)` 重放；
		// 2. 依次保存两条合法书签：
		//    `{ title: "Chord 文档", tag: "chord", url: "https://example.com/chord" }`
		//    `{ title: "SQLite 指南", tag: "sqlite", url: "https://example.com/sqlite" }`
		//    再尝试保存一条非 https 书签 `{ title: "无效链接", tag: "bad", url: "http://bad.test" }` 验证回滚；
		// 3. 等待监听帧派发完成后取消监听并等待 `watch.closed`，读取 `tags`、`count`、`firstUrl`，
		//    释放引用并返回完整结果。
		const store = await host.get(BookmarkStore, {}, context);
		const { context: watchCtx, cancel } = withCancel(context);
		const watch = await store.bookmarks.watch(watchCtx);
		let replayed = watch.value;
		const opsBatches: Op[][] = [];
		watch.start(async (call) => {
			if (call.kind === "value") {
				opsBatches.push([...call.ops]);
				replayed = applyImmutable(replayed, call.ops);
			}
		});

		const firstId = await store.save(
			{ title: "Chord 文档", tag: "chord", url: "https://example.com/chord" },
			context,
		);
		await store.save(
			{
				title: "SQLite 指南",
				tag: "sqlite",
				url: "https://example.com/sqlite",
			},
			context,
		);

		let rolledBack = false;
		try {
			await store.save(
				{ title: "无效链接", tag: "bad", url: "http://bad.test" },
				context,
			);
		} catch {
			rolledBack = store.count.value === 2;
		}

		await new Promise((resolve) => setTimeout(resolve, 30));
		cancel();
		await watch.closed;

		const tags = [...store.tags.value];
		const count = store.count.value;
		const firstUrl = await store.urlOf({ id: firstId }, context);
		store.release();

		return {
			tags,
			count,
			firstUrl,
			rolledBack,
			opsBatches,
			replayed,
		};
	} finally {
		await host.close(context);
	}
}
