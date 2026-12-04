import {
	constant,
	createHost,
	defineFacet,
	int,
	isChordError,
	local,
	method,
	obj,
	str,
} from "@earendil-works/chord";
import {
	BACKGROUND_CONTEXT,
	type Context,
} from "@earendil-works/chord/context";

/**
 * 宿主级时钟合约（示范用）。
 *
 * `params` 为空对象，意味着整个宿主只存在唯一一个实例，且会在 `host.load()` 期间立即激活。
 */
export const Clock = local("example.clock", {
	version: 1,
	params: {},
	members: {
		started: int(),
	},
});

/**
 * 按语言寻址的问候对象合约（示范用）。
 *
 * `params` 包含 `language`，宿主会为每种不同的语言按需创建一个受管实例；
 * 相同参数多次 `host.get()` 共享同一实例，直到全部引用释放。
 */
export const Greeter = local("example.greeter", {
	version: 1,
	params: { language: str() },
	members: {
		language: str(),
		greet: method(obj({ name: str() }), str()),
	},
});

/** 示范流程（Clock + Greeter）的结构化运行结果。 */
export type ObjectsDemoResult = {
	/** 工厂激活期间按顺序记录的生命周期日志。 */
	events: string[];
	/** `Clock` 实例激活时记录的时间戳。 */
	clockStarted: number;
	/** 从 `Greeter` 活引用读取到的语言标识。 */
	language: string;
	/** 调用 `greet({ name: "世界" })` 返回的问候语。 */
	greeting: string;
	/** 相同参数两次 `host.get()` 是否只触发了一次工厂创建。 */
	sameInstance: boolean;
	/** 传入非法入参时捕获到的 `ChordError.code`（预期 `"invalid"`）。 */
	invalidErrorCode: string;
	/** 释放全部引用后再读取状态时捕获到的 `ChordError.code`（预期 `"released"`）。 */
	releasedErrorCode: string;
};

/**
 * 创建注册 `Clock` 与 `Greeter` 的示范切面（Facet）。
 */
export function createObjectsFacet(events: string[]) {
	return defineFacet((host) => {
		// 空参数合约：在 `host.load()` 阶段立即激活。
		host.serve(Clock, () => {
			events.push("clock: created at load");
			return {
				started: constant(Date.now()),
			};
		});

		// 带参数合约：延迟到首次按某语言 `host.get()` 时才激活。
		host.serve(Greeter, ({ language }) => {
			events.push(`greeter ${language}: created`);
			return {
				language: constant(language),
				greet: async ({ name }) =>
					language === "zh" ? `你好，${name}` : `Hello, ${name}`,
			};
		});
	});
}

/**
 * 运行完整的 `Clock` + `Greeter` 示范流程，展示激活时机、同参复用、Schema 校验与引用释放。
 */
export async function runObjectsDemo(
	context: Context = BACKGROUND_CONTEXT,
): Promise<ObjectsDemoResult> {
	const events: string[] = [];
	const host = createHost({
		onError: (error) => {
			events.push(`background error: ${String(error)}`);
		},
	});

	try {
		// 加载切面并读取立即激活的宿主级单例 Clock。
		await host.load(
			[{ name: "@example/objects", facet: createObjectsFacet(events) }],
			context,
		);
		const clock = await host.get(Clock, {}, context);
		const clockStarted = clock.started.value;
		clock.release();

		// 两次相同参数 host.get() 共享同一底层实例，工厂只执行一次。
		const first = await host.get(Greeter, { language: "zh" }, context);
		const second = await host.get(Greeter, { language: "zh" }, context);
		const language = first.language.value;
		const greeting = await first.greet({ name: "世界" }, context);
		const sameInstance =
			events.filter((event) => event === "greeter zh: created").length === 1;

		// 传入不符合合约 Schema 的入参，宿主在对象边界拒绝调用并抛出 invalid 错误。
		let invalidErrorCode = "";
		try {
			await first.greet({ name: 42 as unknown as string }, context);
		} catch (error) {
			if (isChordError(error, "invalid")) invalidErrorCode = error.code;
		}

		// 释放全部活引用后对象结束，继续访问已释放引用会抛出 released 错误。
		first.release();
		second.release();
		let releasedErrorCode = "";
		try {
			void first.language.value;
		} catch (error) {
			if (isChordError(error, "released")) releasedErrorCode = error.code;
		}

		return {
			events,
			clockStarted,
			language,
			greeting,
			sameInstance,
			invalidErrorCode,
			releasedErrorCode,
		};
	} finally {
		await host.close(context);
	}
}

/**
 * 按角色寻址的身份铭牌合约（练习用）。
 *
 * `params` 为 `{ role: str() }`，`members` 暴露只读状态 `role` 与格式化铭牌的方法 `badge`。
 */
export const Profile = local("example.profile", {
	version: 1,
	params: { role: str() },
	members: {
		role: str(),
		badge: method(obj({ name: str() }), str()),
	},
});

/** 练习流程（Profile）的结构化运行结果。 */
export type ProfileExerciseResult = {
	/** 工厂激活期间记录的生命周期日志。 */
	events: string[];
	/** 从 `Profile` 活引用读取到的角色标识。 */
	role: string;
	/** 调用 `badge({ name: "Alice" })` 返回的铭牌文本（预期 `"[admin] Alice"`）。 */
	badge: string;
	/** 相同参数两次 `host.get()` 是否只触发了一次工厂创建。 */
	sameInstance: boolean;
	/** 传入非法入参时捕获到的 `ChordError.code`（预期 `"invalid"`）。 */
	invalidErrorCode: string;
	/** 释放全部引用后再读取状态时捕获到的 `ChordError.code`（预期 `"released"`）。 */
	releasedErrorCode: string;
};

/**
 * 创建注册 `Profile` 的练习切面（Facet）。
 */
export function createProfileFacet(events: string[]) {
	return defineFacet((host) => {
		// 注册带参数的 Profile 工厂：首次按某角色 `host.get()` 时才执行，
		// 向 `events` 推入 `profile ${role}: created`，返回 `role: constant(role)`
		// 与异步方法 `badge({ name })`（返回 `[${role}] ${name}`）。
		host.serve(Profile, ({ role }) => {
			events.push(`profile ${role}: created`);
			return {
				role: constant(role),
				badge: async ({ name }) => `[${role}] ${name}`,
			};
		});
	});
}

/**
 * 运行 `Profile` 练习流程，验证按需激活、同参复用、非法入参拦截与释放报错。
 */
export async function runProfileExercise(
	context: Context = BACKGROUND_CONTEXT,
): Promise<ProfileExerciseResult> {
	const events: string[] = [];
	const host = createHost({
		onError: (error) => {
			events.push(`background error: ${String(error)}`);
		},
	});

	try {
		await host.load(
			[{ name: "@example/profile", facet: createProfileFacet(events) }],
			context,
		);

		// 获取两个 `{ role: "admin" }` 活引用验证同参复用，读取 `role` 并调用 `badge({ name: "Alice" })`，
		// 接着传入非法入参 `{ name: 123 }` 捕获 `invalid` 错误，最后释放全部引用并验证读取抛出 `released` 错误。
		const first = await host.get(Profile, { role: "admin" }, context);
		const second = await host.get(Profile, { role: "admin" }, context);
		const role = first.role.value;
		const badge = await first.badge({ name: "Alice" }, context);
		const sameInstance =
			events.filter((event) => event === "profile admin: created").length === 1;

		let invalidErrorCode = "";
		try {
			await first.badge({ name: 123 as unknown as string }, context);
		} catch (error) {
			if (isChordError(error, "invalid")) invalidErrorCode = error.code;
		}

		first.release();
		second.release();
		let releasedErrorCode = "";
		try {
			void first.role.value;
		} catch (error) {
			if (isChordError(error, "released")) releasedErrorCode = error.code;
		}

		return {
			events,
			role,
			badge,
			sameInstance,
			invalidErrorCode,
			releasedErrorCode,
		};
	} finally {
		await host.close(context);
	}
}
