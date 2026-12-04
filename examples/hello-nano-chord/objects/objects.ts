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
} from "nano-chord";
import { BACKGROUND_CONTEXT, type Context } from "nano-chord/context";

/** 宿主级时钟合约（与第 10.1 课完全一致）。 */
export const Clock = local("example.clock", {
	version: 1,
	params: {},
	members: {
		started: int(),
	},
});

/** 按语言寻址的问候对象合约（与第 10.1 课完全一致）。 */
export const Greeter = local("example.greeter", {
	version: 1,
	params: { language: str() },
	members: {
		language: str(),
		greet: method(obj({ name: str() }), str()),
	},
});

/** 按角色寻址的身份铭牌合约（与第 10.1 课完全一致）。 */
export const Profile = local("example.profile", {
	version: 1,
	params: { role: str() },
	members: {
		role: str(),
		badge: method(obj({ name: str() }), str()),
	},
});

/** 对照验收的结构化运行结果。 */
export type ObjectsDemoResult = {
	events: string[];
	clockStarted: number;
	language: string;
	greeting: string;
	sameInstance: boolean;
	invalidErrorCode: string;
	releasedErrorCode: string;
};

/** 创建注册 `Clock`、`Greeter` 与 `Profile` 的切面。 */
export function createObjectsFacet(events: string[]) {
	return defineFacet((host) => {
		host.serve(Clock, () => {
			events.push("clock: created at load");
			return {
				started: constant(Date.now()),
			};
		});

		host.serve(Greeter, ({ language }) => {
			events.push(`greeter ${language}: created`);
			return {
				language: constant(language),
				greet: async ({ name }) =>
					language === "zh" ? `你好，${name}` : `Hello, ${name}`,
			};
		});

		host.serve(Profile, ({ role }) => {
			events.push(`profile ${role}: created`);
			return {
				role: constant(role),
				badge: async ({ name }) => `[${role}] ${name}`,
			};
		});
	});
}

/** 用 `nano-chord` 跑通第 10.1 课的完整 `Clock` + `Greeter` 流程。 */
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
		await host.load(
			[{ name: "@example/objects", facet: createObjectsFacet(events) }],
			context,
		);
		const clock = await host.get(Clock, {}, context);
		const clockStarted = clock.started.value;
		clock.release();

		const first = await host.get(Greeter, { language: "zh" }, context);
		const second = await host.get(Greeter, { language: "zh" }, context);
		const language = first.language.value;
		const greeting = await first.greet({ name: "世界" }, context);
		const sameInstance =
			events.filter((event) => event === "greeter zh: created").length === 1;

		let invalidErrorCode = "";
		try {
			await first.greet({ name: 42 as unknown as string }, context);
		} catch (error) {
			if (isChordError(error, "invalid")) invalidErrorCode = error.code;
		}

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
