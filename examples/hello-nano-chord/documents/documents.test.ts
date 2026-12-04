import {
	constant,
	createHost,
	defineDocument,
	defineFacet,
	int,
	local,
	mapShared,
	method,
	obj,
	str,
} from "nano-chord";
import { BACKGROUND_CONTEXT, withCancel } from "nano-chord/context";
import { applyImmutable, type Op } from "nano-chord/delta";
import { describe, expect, it } from "vitest";
import {
	createTodoBoardFacet,
	NotesDoc,
	runDocumentsDemo,
	TodoBoard,
	TodosDoc,
} from "./documents.ts";

describe("nano-chord 事务文档、派生与背压监听", () => {
	it("基础原语：defineDocument 单例/按键描述符与 constant().watch() 取消生命周期正常", async () => {
		expect(TodosDoc.keyed).toBe(false);
		expect(NotesDoc.keyed).toBe(true);

		const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
		const watch = await constant(42).watch(context);
		expect(watch.value).toBe(42);
		cancel();
		await watch.closed;
	});

	it.skip("对照验收：TodoBoard 原子事务回滚、mapShared 增量派生、慢监听折叠与差分重放", async () => {
		const result = await runDocumentsDemo();

		expect(result.count).toBe(3);
		expect(result.titles).toEqual([
			"#1 学习 Chord 文档事",
			"#2 理解 Delta 差分",
			"#3 掌握 Watch 监听",
		]);
		expect(result.computedTitles).toEqual([
			"学习 Chord 文档事务",
			"理解 Delta 差分",
			"掌握 Watch 监听",
		]);
		expect(result.firstNote).toBe("重点看回滚");
		expect(result.rolledBack).toBe(true);
		expect(result.watchOps.length).toBeGreaterThanOrEqual(1);
		expect(result.slowFrameCount).toBeGreaterThanOrEqual(1);
		expect(result.slowFrameCount).toBeLessThan(3);
		expect(result.replayed).toEqual({
			items: [
				{ id: 1, text: "学习 Chord 文档事务" },
				{ id: 2, text: "理解 Delta 差分" },
				{ id: 3, text: "掌握 Watch 监听" },
			],
			next: 4,
		});
	});

	it.skip("对照验收：mapShared 追加不重算旧条目，derive 监听支持 ops 重放且 release() 自动关闭监听", async () => {
		const computed: string[] = [];
		const host = createHost();
		try {
			await host.load(
				[
					{
						name: "@example/todo-board",
						facet: createTodoBoardFacet(computed),
					},
				],
				BACKGROUND_CONTEXT,
			);
			const board = await host.get(TodoBoard, {}, BACKGROUND_CONTEXT);

			await board.add({ text: "第一条" }, BACKGROUND_CONTEXT);
			expect(board.titles.value).toEqual(["#1 第一条"]);
			expect(computed).toEqual(["第一条"]);

			// 再追加一条后读取派生：mapShared 应只计算新增的“第二条”，旧条目命中 WeakMap 缓存。
			await board.add({ text: "第二条" }, BACKGROUND_CONTEXT);
			expect(board.titles.value).toEqual(["#1 第一条", "#2 第二条"]);
			expect(computed).toEqual(["第一条", "第二条"]);

			// 监听派生状态 titles 并验证 release() 会自动终止挂在该活引用上的监听。
			const titlesWatch = await board.titles.watch(BACKGROUND_CONTEXT);
			let replayedTitles = titlesWatch.value;
			const opsList: Op[][] = [];
			titlesWatch.start(async (call) => {
				if (call.kind === "value") {
					opsList.push([...call.ops]);
					replayedTitles = applyImmutable(replayedTitles, call.ops);
				}
			});

			await board.add({ text: "第三条" }, BACKGROUND_CONTEXT);
			await new Promise((resolve) => setTimeout(resolve, 25));
			expect(opsList.length).toBeGreaterThanOrEqual(1);
			expect(replayedTitles).toEqual(["#1 第一条", "#2 第二条", "#3 第三条"]);

			board.release();
			await titlesWatch.closed;
		} finally {
			await host.close(BACKGROUND_CONTEXT);
		}

		// 验证无参方法与单文档快捷 change() 也能正常工作。
		const CounterDoc = defineDocument("counter", {
			schema: obj({ n: int() }),
			version: 1,
			initial: () => ({ n: 0 }),
		});
		const Counter = local("example.counter", {
			version: 1,
			params: {},
			members: {
				count: obj({ n: int() }),
				label: str(),
				bump: method(),
			},
		});
		const counterHost = createHost();
		try {
			await counterHost.load(
				[
					{
						name: "@example/counter",
						facet: defineFacet((h) => {
							h.serve(Counter, (_, self) => {
								const doc = self.document(CounterDoc);
								const project = mapShared((x: { n: number }) => `n=${x.n}`);
								return {
									count: doc,
									label: self.derive([doc], ([d]) => project([d])[0]),
									bump: async (ctx) => {
										await doc.change((draft) => {
											draft.n += 1;
										}, ctx);
										return null;
									},
								};
							});
						}),
					},
				],
				BACKGROUND_CONTEXT,
			);
			const counter = await counterHost.get(Counter, {}, BACKGROUND_CONTEXT);
			await counter.bump(BACKGROUND_CONTEXT);
			expect(counter.count.value.n).toBe(1);
			expect(counter.label.value).toBe("n=1");
			counter.release();
		} finally {
			await counterHost.close(BACKGROUND_CONTEXT);
		}
	});
});
