import { describe, expect, it } from "vitest";
import { runGuardedTodoSession } from "./extensions.ts";

describe("pi-durable 扩展、工具守卫与自定义文档", () => {
	it("未装守卫时，add_todo 与 clear_todos 均在事务中直接修改持久化 TodoDoc", async () => {
		const result = await runGuardedTodoSession({
			withGuard: false,
			fauxOptions: {
				tokensPerSecond: 200,
				tokenSize: { min: 4, max: 6 },
			},
		});

		expect(result.mode).toBe("faux");
		expect(result.toolResults).toHaveLength(3);
		expect(result.toolResults.every((tool) => !tool.isError)).toBe(true);
		// 无守卫时 clear_todos 会直接清空 TodoDoc
		expect(result.todos).toEqual([]);
	});

	it.skip("装入 beforeTool 守卫后，拦截 clear_todos 并返回 blocked 诊断，TodoDoc 数据完好", async () => {
		const result = await runGuardedTodoSession({
			fauxOptions: {
				tokensPerSecond: 200,
				tokenSize: { min: 4, max: 6 },
			},
		});

		expect(result.clearToolResult).toBeDefined();
		expect(result.clearToolResult?.isError).toBe(true);
		expect(result.clearToolResult?.diagnosticCodes).toContain("blocked");
		expect(result.clearToolResult?.text).toContain("守卫拦截");
		expect(result.todos).toEqual(["带护照", "查潮汐"]);
	});
});
