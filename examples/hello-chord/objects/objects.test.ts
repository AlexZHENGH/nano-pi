import { createHost, isChordError } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it } from "vitest";
import {
	createProfileFacet,
	Profile,
	runObjectsDemo,
	runProfileExercise,
} from "./objects.ts";

describe("Chord 合约、宿主与活引用", () => {
	it("示范流程：Clock 立即激活，Greeter 同参复用并校验 invalid / released 错误", async () => {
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
	});

	it.skip("练习验收：Profile 按需激活、同参复用、异参隔离并拦截非法入参", async () => {
		const events: string[] = [];
		const host = createHost({
			onError: (error) => {
				events.push(`background error: ${String(error)}`);
			},
		});

		try {
			await host.load(
				[{ name: "@example/profile", facet: createProfileFacet(events) }],
				BACKGROUND_CONTEXT,
			);
			// 未获取 Profile 前，工厂不会提前执行。
			expect(events).toEqual([]);

			// 两次相同参数 host.get() 共享同一个底层实例，工厂只执行一次。
			const adminFirst = await host.get(
				Profile,
				{ role: "admin" },
				BACKGROUND_CONTEXT,
			);
			const adminSecond = await host.get(
				Profile,
				{ role: "admin" },
				BACKGROUND_CONTEXT,
			);
			expect(adminFirst.role.value).toBe("admin");
			expect(
				await adminFirst.badge({ name: "Alice" }, BACKGROUND_CONTEXT),
			).toBe("[admin] Alice");
			expect(events).toEqual(["profile admin: created"]);

			// 不同参数会创建相互独立的受管实例。
			const guest = await host.get(
				Profile,
				{ role: "guest" },
				BACKGROUND_CONTEXT,
			);
			expect(await guest.badge({ name: "Bob" }, BACKGROUND_CONTEXT)).toBe(
				"[guest] Bob",
			);
			expect(events).toEqual([
				"profile admin: created",
				"profile guest: created",
			]);

			// 传入不符合合约 Schema 的入参时，宿主拒绝调用并抛出 invalid 错误。
			let invalidCode = "";
			try {
				await adminSecond.badge(
					{ name: 123 as unknown as string },
					BACKGROUND_CONTEXT,
				);
			} catch (error) {
				if (isChordError(error, "invalid")) invalidCode = error.code;
			}
			expect(invalidCode).toBe("invalid");

			adminFirst.release();
			adminSecond.release();
			guest.release();
		} finally {
			await host.close(BACKGROUND_CONTEXT);
		}
	});

	it.skip("练习验收：释放全部引用后访问抛出 released，且再次获取会重新创建实例", async () => {
		const result = await runProfileExercise();

		expect(result.role).toBe("admin");
		expect(result.badge).toBe("[admin] Alice");
		expect(result.sameInstance).toBe(true);
		expect(result.invalidErrorCode).toBe("invalid");
		expect(result.releasedErrorCode).toBe("released");

		// 验证释放全部引用后对象确实结束：重新 host.get() 会再次触发工厂创建。
		const events: string[] = [];
		const host = createHost({
			onError: (error) => {
				events.push(`background error: ${String(error)}`);
			},
		});

		try {
			await host.load(
				[{ name: "@example/profile", facet: createProfileFacet(events) }],
				BACKGROUND_CONTEXT,
			);
			const ref = await host.get(
				Profile,
				{ role: "admin" },
				BACKGROUND_CONTEXT,
			);
			ref.release();

			let releasedCode = "";
			try {
				void ref.role.value;
			} catch (error) {
				if (isChordError(error, "released")) releasedCode = error.code;
			}
			expect(releasedCode).toBe("released");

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
	});
});
