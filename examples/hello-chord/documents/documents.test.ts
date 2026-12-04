import { createHost } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withCancel } from "@earendil-works/chord/context";
import { applyImmutable, type Op } from "@earendil-works/chord/delta";
import { describe, expect, it } from "vitest";
import {
	BookmarkStore,
	createBookmarkFacet,
	runBookmarkExercise,
	runDocumentsDemo,
} from "./documents.ts";

describe("Chord 事务文档、派生与差分监听", () => {
	it("示范流程：TodoBoard 原子事务回滚、mapShared 增量派生、监听折叠与 Delta 重放", async () => {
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
		// 连续提交时慢监听器处于忙碌态，帧数应严格少于 3 次提交。
		expect(result.slowFrameCount).toBeGreaterThanOrEqual(1);
		expect(result.slowFrameCount).toBeLessThan(3);
		expect(result.deltaReplica).toEqual({ output: "ready\n", count: 1 });
	});

	it.skip("练习验收：BookmarkStore 跨文档原子写入、非法 URL 回滚与派生视图", async () => {
		const host = createHost({
			onError: (error) => {
				throw error;
			},
		});

		try {
			await host.load(
				[{ name: "@example/bookmark-store", facet: createBookmarkFacet() }],
				BACKGROUND_CONTEXT,
			);
			const store = await host.get(BookmarkStore, {}, BACKGROUND_CONTEXT);

			const id1 = await store.save(
				{
					title: "Chord 文档",
					tag: "chord",
					url: "https://example.com/chord",
				},
				BACKGROUND_CONTEXT,
			);
			const id2 = await store.save(
				{
					title: "Chord 设计",
					tag: "chord",
					url: "https://example.com/design",
				},
				BACKGROUND_CONTEXT,
			);

			expect(id1).toBe(1);
			expect(id2).toBe(2);
			expect(store.count.value).toBe(2);
			expect(store.tags.value).toEqual(["chord"]);
			expect(await store.urlOf({ id: id1 }, BACKGROUND_CONTEXT)).toBe(
				"https://example.com/chord",
			);

			// 非 https URL 在事务内抛错，bookmarks 与 details 都不应产生脏写。
			await expect(
				store.save(
					{ title: "非法链接", tag: "bad", url: "http://bad.test" },
					BACKGROUND_CONTEXT,
				),
			).rejects.toThrow();
			expect(store.count.value).toBe(2);
			expect(store.bookmarks.value.next).toBe(3);
			expect(await store.urlOf({ id: 3 }, BACKGROUND_CONTEXT)).toBe("(未找到)");

			store.release();
		} finally {
			await host.close(BACKGROUND_CONTEXT);
		}
	});

	it.skip("练习验收：watch() 收集差分并用 applyImmutable() 重放得到一致副本", async () => {
		const result = await runBookmarkExercise();

		expect(result.count).toBe(2);
		expect(result.tags).toEqual(["chord", "sqlite"]);
		expect(result.firstUrl).toBe("https://example.com/chord");
		expect(result.rolledBack).toBe(true);
		expect(result.opsBatches.length).toBeGreaterThanOrEqual(1);
		expect(result.replayed).toEqual({
			items: [
				{ id: 1, title: "Chord 文档", tag: "chord" },
				{ id: 2, title: "SQLite 指南", tag: "sqlite" },
			],
			next: 3,
		});

		// 验证 withCancel() 能显式关闭监听并让 watch.closed 正常结束。
		const host = createHost({
			onError: (error) => {
				throw error;
			},
		});
		try {
			await host.load(
				[{ name: "@example/bookmark-store", facet: createBookmarkFacet() }],
				BACKGROUND_CONTEXT,
			);
			const store = await host.get(BookmarkStore, {}, BACKGROUND_CONTEXT);
			const { context: watchCtx, cancel } = withCancel(BACKGROUND_CONTEXT);
			const watch = await store.bookmarks.watch(watchCtx);
			let replica = watch.value;
			const opsList: Op[][] = [];
			watch.start(async (call) => {
				if (call.kind === "value") {
					opsList.push([...call.ops]);
					replica = applyImmutable(replica, call.ops);
				}
			});

			await store.save(
				{ title: "测试", tag: "t", url: "https://example.com/t" },
				BACKGROUND_CONTEXT,
			);
			await new Promise((resolve) => setTimeout(resolve, 20));
			cancel();
			await watch.closed;

			expect(opsList.length).toBeGreaterThanOrEqual(1);
			expect(replica).toEqual(store.bookmarks.value);
			store.release();
		} finally {
			await host.close(BACKGROUND_CONTEXT);
		}
	});
});
