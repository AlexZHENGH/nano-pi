import { ChordError, createHost, isChordError } from "nano-chord";
import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	createContextKey,
	withCancel,
	withContextValue,
	withoutAbortSignal,
} from "nano-chord/context";
import { describe, expect, it } from "vitest";
import {
	Clock,
	createObjectsFacet,
	Greeter,
	Profile,
	runObjectsDemo,
} from "./objects.ts";

describe("nano-chord 合约、上下文与宿主生命周期", () => {
	it("基础原语：ChordError 类型收窄、Context 键值链与级联取消、合约描述符工作正常", async () => {
		const err = new ChordError("invalid", "参数不合法", "schema");
		expect(isChordError(err)).toBe(true);
		expect(isChordError(err, "invalid")).toBe(true);
		expect(isChordError(err, "released")).toBe(false);

		const traceTag = createContextKey<string>("traceTag");
		const tagged = withContextValue(traceTag, "req-1", BACKGROUND_CONTEXT);
		expect(tagged.value(traceTag)).toBe("req-1");
		expect(BACKGROUND_CONTEXT.value(traceTag)).toBeUndefined();

		const parent = withCancel(tagged);
		const child = withCancel(parent.context);
		expect(child.context.value(traceTag)).toBe("req-1");
		expect(child.context.abortSignal?.aborted).toBe(false);
		parent.cancel("stop");
		expect(child.context.abortSignal?.aborted).toBe(true);

		const cleanup = withoutAbortSignal(child.context);
		expect(cleanup.abortSignal).toBeUndefined();
		expect(cleanup.value(traceTag)).toBe("req-1");

		await expect(
			awaitWithContext(new Promise(() => {}), child.context),
		).rejects.toThrow();

		expect(Clock.kind).toBe("local");
		expect(Greeter.name).toBe("example.greeter");
	});

	it.skip("对照验收：Clock 立即激活，Greeter 按需激活、同参复用、异参隔离并拦截 invalid 入参", async () => {
		const result = await runObjectsDemo();

		expect(result.events).toEqual([
			"clock: created at load",
			"greeter zh: created",
		]);
		expect(result.clockStarted).toBeGreaterThan(0);
		expect(result.language).toBe("zh");
		expect(result.greeting).toBe("你好，世界");
		expect(result.sameInstance).toBe(true);
		expect(result.invalidErrorCode).toBe("invalid");
		expect(result.releasedErrorCode).toBe("released");

		// 验证不同参数会激活互不干扰的独立实例。
		const events: string[] = [];
		const host = createHost();
		try {
			await host.load(
				[{ name: "@example/objects", facet: createObjectsFacet(events) }],
				BACKGROUND_CONTEXT,
			);
			const zh = await host.get(
				Greeter,
				{ language: "zh" },
				BACKGROUND_CONTEXT,
			);
			const en = await host.get(
				Greeter,
				{ language: "en" },
				BACKGROUND_CONTEXT,
			);
			expect(await en.greet({ name: "Chord" }, BACKGROUND_CONTEXT)).toBe(
				"Hello, Chord",
			);
			expect(events).toEqual([
				"clock: created at load",
				"greeter zh: created",
				"greeter en: created",
			]);
			zh.release();
			en.release();
		} finally {
			await host.close(BACKGROUND_CONTEXT);
		}
	});

	it.skip("对照验收：Profile 幂等 release() 归零回收，释放后访问抛 released，再次获取重新激活", async () => {
		const events: string[] = [];
		const host = createHost();

		try {
			await host.load(
				[{ name: "@example/objects", facet: createObjectsFacet(events) }],
				BACKGROUND_CONTEXT,
			);
			const first = await host.get(
				Profile,
				{ role: "admin" },
				BACKGROUND_CONTEXT,
			);
			const second = await host.get(
				Profile,
				{ role: "admin" },
				BACKGROUND_CONTEXT,
			);
			expect(await first.badge({ name: "Alice" }, BACKGROUND_CONTEXT)).toBe(
				"[admin] Alice",
			);

			// 重复调用同一个引用的 release() 必须幂等，不能多扣引用计数导致 second 提前失效。
			first.release();
			first.release();
			expect(second.role.value).toBe("admin");

			// 释放最后一个引用后，实例回收，再读取抛出 released。
			second.release();
			let releasedCode = "";
			try {
				void second.role.value;
			} catch (error) {
				if (isChordError(error, "released")) releasedCode = error.code;
			}
			expect(releasedCode).toBe("released");

			// 再次 host.get() 会重新执行工厂激活全新实例。
			const recreated = await host.get(
				Profile,
				{ role: "admin" },
				BACKGROUND_CONTEXT,
			);
			expect(
				events.filter((event) => event === "profile admin: created"),
			).toHaveLength(2);
			recreated.release();
		} finally {
			await host.close(BACKGROUND_CONTEXT);
		}

		// 关闭宿主后继续调用 host.get() 应抛出 closed 错误。
		let closedCode = "";
		try {
			await host.get(Profile, { role: "admin" }, BACKGROUND_CONTEXT);
		} catch (error) {
			if (isChordError(error, "closed")) closedCode = error.code;
		}
		expect(closedCode).toBe("closed");
	});
});
