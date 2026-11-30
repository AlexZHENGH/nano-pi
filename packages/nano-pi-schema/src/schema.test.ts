import { expect, expectTypeOf, it } from "vitest";
import { arr, bool, compile, int, lit, num, obj, opt, type Static, str } from "./index.ts";

it.skip("构建器生成可序列化的标准 JSON Schema，required 仅包含必填字段", () => {
	const SearchArgs = obj(
		{
			sku: str({ description: "商品编号", minLength: 2 }),
			limit: opt(int({ minimum: 1, maximum: 50 })),
			order: opt(lit("asc")),
			includeEmpty: opt(bool()),
			tags: opt(arr(str())),
		},
		{ description: "按条件查询商品库存" },
	);

	// 序列化再反序列化后应是纯净的 JSON Schema，不含 Symbol 或非标准字段。
	expect(JSON.parse(JSON.stringify(SearchArgs))).toEqual({
		type: "object",
		description: "按条件查询商品库存",
		properties: {
			sku: { type: "string", description: "商品编号", minLength: 2 },
			limit: { type: "integer", minimum: 1, maximum: 50 },
			order: { const: "asc" },
			includeEmpty: { type: "boolean" },
			tags: { type: "array", items: { type: "string" } },
		},
		required: ["sku"],
		additionalProperties: false,
	});
});

it.skip("Static<typeof schema> 精确推导出必填、可选、数组和字面量类型", () => {
	const OrderArgs = obj({
		sku: str(),
		quantity: int(),
		discount: opt(num()),
		tags: arr(str()),
		mode: opt(lit("fast")),
	});

	type OrderArgs = Static<typeof OrderArgs>;
	expectTypeOf<OrderArgs>().toEqualTypeOf<{
		sku: string;
		quantity: number;
		tags: string[];
		discount?: number;
		mode?: "fast";
	}>();

	const validator = compile(OrderArgs);
	const parsed = validator.parse({
		sku: "KB-75",
		quantity: 2,
		tags: ["keyboard"],
	});
	expect(parsed).toEqual({
		ok: true,
		value: { sku: "KB-75", quantity: 2, tags: ["keyboard"] },
	});
	if (parsed.ok) {
		expectTypeOf(parsed.value).toEqualTypeOf<OrderArgs>();
	}
});

it.skip("compile().parse() 校验缺字段、类型错误、整数与范围限制及多余字段", () => {
	const ItemArgs = obj({
		sku: str({ minLength: 3, maxLength: 10 }),
		count: int({ minimum: 1, maximum: 5 }),
		mode: opt(lit("fast")),
	});
	const validator = compile(ItemArgs);

	// 1. 缺少必填字段与多余字段。
	const missingResult = validator.parse({ extra: true });
	expect(missingResult.ok).toBe(false);
	if (!missingResult.ok) {
		expect(missingResult.errors.map((e) => e.path)).toEqual(["/sku", "/count", "/extra"]);
	}

	// 2. 字符串过短、非整数和字面量不匹配。
	const invalidResult = validator.parse({
		sku: "A",
		count: 1.5,
		mode: "slow",
	});
	expect(invalidResult.ok).toBe(false);
	if (!invalidResult.ok) {
		expect(invalidResult.errors.map((e) => e.path)).toEqual(["/sku", "/count", "/mode"]);
	}
});

it.skip("compile().parse() 对嵌套数组与对象返回精确的 JSON Pointer 错误路径", () => {
	const BatchArgs = obj({
		items: arr(
			obj({
				sku: str(),
				qty: int({ minimum: 1 }),
			}),
		),
	});
	const validator = compile(BatchArgs);

	const result = validator.parse({
		items: [
			{ sku: "KB-75", qty: 2 },
			{ sku: "MOUSE-02", qty: 0 },
		],
	});
	expect(result.ok).toBe(false);
	if (!result.ok) {
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0].path).toBe("/items/1/qty");
	}
});
