import {
	applyImmutable,
	assertSafePath,
	diffValues,
	type Op,
	track,
	UnsafePathError,
} from "nano-chord/delta";
import { describe, expect, it } from "vitest";
import { runDeltaDemo } from "./delta.ts";

describe("nano-chord/delta JSON 差分追踪引擎", () => {
	it("基础守卫：assertSafePath 拦截原型污染路径，track 拒绝过期 adopt()", () => {
		expect(() => assertSafePath(["__proto__", "isAdmin"])).toThrow(
			UnsafePathError,
		);
		expect(() => assertSafePath(["items", "constructor"])).toThrow(
			UnsafePathError,
		);
		expect(() => assertSafePath(["a", "prototype"])).toThrow(UnsafePathError);
		expect(() => assertSafePath(["items", 0, "text"])).not.toThrow();

		const tracker = track({ count: 0 });
		const stale = tracker.beginChange();
		const fresh = tracker.beginChange();
		fresh.state.count = 1;
		// 人为构造一个已切换过基准的过期 prepared 对象验证 adopt() 校验。
		const stalePrepared = {
			base: { count: 999 },
			next: { count: 1000 },
			ops: [] as Op[],
		};
		expect(() => tracker.adopt(stalePrepared)).toThrow(/过期/);
		void stale;
	});

	it.skip("对照验收：diffValues 与 track() 精准产出 a / p / s / d / r 五种 Op 并可完整重放", () => {
		const result = runDeltaDemo();

		// 字符串前缀扩展应产出 ["a", ["output"], " world\n"] 而不是整串替换。
		expect(result.ops).toContainEqual(["a", ["output"], " world\n"]);
		// 数字变更产出 ["s", ["count"], 1]。
		expect(result.ops).toContainEqual(["s", ["count"], 1]);
		// 数组末尾追加产出单条 splice ["p", ["items"], 1, 0, [{ id: 2, text: "second" }]]。
		expect(result.ops).toContainEqual([
			"p",
			["items"],
			1,
			0,
			[{ id: 2, text: "second" }],
		]);
		// 删除对象属性产出 ["d", ["meta", "tag"]]。
		expect(result.ops).toContainEqual(["d", ["meta", "tag"]]);

		// 重放后的副本应与最新状态完全一致。
		expect(result.replica).toEqual(result.next);
		expect(result.replica.meta).toEqual({ owner: "alice" });

		// 根节点类型变化或原始值变化应产出根替换 ["r", next]。
		const rootOps = diffValues({ a: 1 }, [1, 2, 3]);
		expect(rootOps).toEqual([["r", [1, 2, 3]]]);
		expect(applyImmutable({ a: 1 } as unknown as number[], rootOps)).toEqual([
			1, 2, 3,
		]);
	});

	it.skip("对照验收：applyImmutable 保持未变更子树结构共享（===），并拦截不安全路径", () => {
		const base = {
			output: "hi",
			unchanged: { nested: [1, 2, 3] },
			meta: { owner: "alice", extra: "x" },
		};
		const ops: Op[] = [
			["a", ["output"], "!"],
			["d", ["meta", "extra"]],
		];

		const next = applyImmutable(base, ops);
		// 原对象不得被原地修改。
		expect(base.output).toBe("hi");
		expect(base.meta.extra).toBe("x");
		// 目标值正确更新。
		expect(next.output).toBe("hi!");
		expect(next.meta).toEqual({ owner: "alice" });
		// 未触及的兄弟子树保持完全相同的对象引用（结构共享）。
		expect(next.unchanged).toBe(base.unchanged);
		expect(next.unchanged.nested).toBe(base.unchanged.nested);

		// 即使手动传入恶意 Op，applyImmutable 也必须在写入前拦截。
		expect(() =>
			applyImmutable(base, [["s", ["__proto__", "polluted"], true]]),
		).toThrow(UnsafePathError);
	});
});
