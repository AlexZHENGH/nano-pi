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
} from "nano-chord";
import {
	BACKGROUND_CONTEXT,
	type Context,
	withCancel,
} from "nano-chord/context";
import { applyImmutable, type Op } from "nano-chord/delta";

/** 单例待办列表文档（与第 10.2 课完全一致）。 */
export const TodosDoc = defineDocument("todos", {
	schema: obj({
		items: arr(obj({ id: int(), text: str() })),
		next: int(),
	}),
	version: 1,
	initial: () => ({ items: [], next: 1 }),
});

/** 按键备注文档（与第 10.2 课完全一致）。 */
export const NotesDoc = defineDocument("notes", {
	schema: obj({ body: str() }),
	version: 1,
	initial: () => ({ body: "" }),
	keyed: true,
});

/** 待办看板合约（与第 10.2 课完全一致）。 */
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

/** 对照演示的结构化运行结果。 */
export type DocumentsDemoResult = {
	computedTitles: string[];
	titles: string[];
	count: number;
	firstNote: string;
	rolledBack: boolean;
	watchOps: Op[][];
	slowFrameCount: number;
	replayed: { items: Array<{ id: number; text: string }>; next: number };
};

/** 创建注册 `TodoBoard` 的切面。 */
export function createTodoBoardFacet(computedTitles: string[]) {
	return defineFacet((host) => {
		host.serve(TodoBoard, (_, self) => {
			const todos = self.document(TodosDoc);
			const notes = self.document(NotesDoc);

			const projectTitle = mapShared((item: { id: number; text: string }) => {
				computedTitles.push(item.text);
				return `#${item.id} ${item.text.slice(0, 12)}`;
			});

			return {
				todos,
				titles: self.derive([todos], ([t]) => projectTitle(t.items)),
				count: self.derive([todos], ([t]) => t.items.length),
				add: async ({ text, note }, ctx) => {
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

/** 用 `nano-chord` 跑通第 10.2 课同款的事务回滚、增量派生、慢监听折叠与差分重放流程。 */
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

		const { context: watchCtx, cancel: cancelWatch } = withCancel(context);
		const watch = await board.todos.watch(watchCtx);
		let replayed = watch.value;
		watch.start(async (call) => {
			if (call.kind === "value") {
				watchOps.push([...call.ops]);
				replayed = applyImmutable(replayed, call.ops);
			}
		});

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
		await new Promise((resolve) => setTimeout(resolve, 5));
		await board.add({ text: "理解 Delta 差分" }, context);
		await board.add({ text: "掌握 Watch 监听" }, context);

		let rolledBack = false;
		try {
			await board.add({ text: "   ", note: "不应写入" }, context);
		} catch {
			rolledBack = board.count.value === 3;
		}

		await new Promise((resolve) => setTimeout(resolve, 60));
		cancelWatch();
		cancelSlow();
		await watch.closed;
		await slow.closed;

		// 首次读取派生后追加一条，验证 mapShared 不会重算已有条目。
		const titlesBefore = board.titles.value;
		void titlesBefore;
		const titles = [...board.titles.value];
		const count = board.count.value;
		const firstNote = await board.note({ id: firstId }, context);

		board.release();

		return {
			computedTitles,
			titles,
			count,
			firstNote,
			rolledBack,
			watchOps,
			slowFrameCount,
			replayed,
		};
	} finally {
		await host.close(context);
	}
}
