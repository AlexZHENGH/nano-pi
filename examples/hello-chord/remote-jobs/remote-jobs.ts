import {
	allow,
	arr,
	constant,
	createHost,
	defineDocument,
	defineFacet,
	defineJob,
	hostKind,
	int,
	local,
	mapShared,
	memoryLinkPair,
	method,
	obj,
	remote,
	sleep,
	str,
} from "@earendil-works/chord";
import {
	BACKGROUND_CONTEXT,
	type Context,
} from "@earendil-works/chord/context";

/** 应用级调用身份：由 Link 在接入端盖章，调用方无法自行伪造。 */
export type AppPrincipal =
	| { kind: "owner" }
	| { kind: "guest"; session: string }
	| { kind: "server" };

/** 服务端宿主类型：远程合约通过 `hostAddress` 指向该宿主地址。 */
export const Server = hostKind("server");

// ============================================================================
// 示范部分：Notes（远程身份视图）与 ShellJob（作业）
// ============================================================================

const NoteSchema = obj({ text: str(), author: str() });
const PublicNoteSchema = obj({ text: str() });

/** 本地共享笔记存储：按会话保存完整笔记，绝不直接跨 Link 暴露。 */
export const NoteStore = local("example.note-store", {
	version: 1,
	params: { session: str() },
	members: {
		notes: arr(NoteSchema),
		add: method(NoteSchema),
	},
});

const NotesDoc = defineDocument("notes", {
	schema: obj({ list: arr(NoteSchema) }),
	version: 1,
	initial: () => ({ list: [] }),
});

/**
 * 远程笔记合约（示范用）：
 * 所有被准入的调用方都能看到脱敏的 `notes` 与 `count`；
 * 仅被授予 `author` 权限标签的调用方才能看到 `authored` 并调用 `add`。
 */
export const Notes = remote("example.notes", {
	version: 1,
	params: { session: str() },
	hostAddress: () => Server(),
	state: {
		notes: arr(PublicNoteSchema),
		count: int(),
		authored: arr(NoteSchema),
	},
	methods: {
		add: method(obj({ text: str() })),
	},
	ticks: {
		author: { gives: ["authored", "add"] },
	},
});

/** 命令作业的运行态文档：随 `run()` 推进实时更新输出。 */
const ShellStateDoc = defineDocument("example.shell.state", {
	schema: obj({ output: str() }),
	version: 1,
	initial: () => ({ output: "" }),
});

/** 命令作业定义：限制同一时刻只能跑 1 个实例（`concurrency: 1`）。 */
export const ShellJob = defineJob("example.shell", {
	version: 1,
	args: obj({ command: str(), steps: int() }),
	result: obj({ exit: int(), output: str() }),
	state: ShellStateDoc,
	concurrency: 1,
});

const ShellEntriesDoc = defineDocument("example.shell.entries", {
	schema: obj({ list: arr(str()) }),
	version: 1,
	initial: () => ({ list: [] }),
});

/** 命令作业运行器合约（示范用）。 */
export const ShellRunner = local("example.shell-runner", {
	version: 1,
	params: {},
	members: {
		entries: arr(str()),
		runCommand: method(
			obj({ command: str(), steps: int(), requestId: str() }),
			str(),
		),
		abortCommand: method(obj({ id: str() })),
	},
});

/** 示范流程的结构化运行结果。 */
export type RemoteJobsDemoResult = {
	/** `owner` 拿到的权限标签列表（含 `"author"`）。 */
	ownerGranted: string[];
	/** `guest` 拿到的权限标签列表（空数组）。 */
	guestGranted: string[];
	/** `guest` 能否访问 `add` 方法（预期 `false`）。 */
	guestCanAdd: boolean;
	/** `owner` 写入后，`guest` 通过 Link 自动收到的脱敏笔记列表。 */
	guestNotes: Array<{ text: string }>;
	/** 相同 `requestId` 重复发起作业是否返回了同一个作业 ID（幂等去重）。 */
	dedupedSameId: boolean;
	/** 任务运行期间发起第二个并发任务是否被 `concurrency: 1` 拒绝。 */
	secondRefused: boolean;
	/** 正常完成与 `abort()` 中止后由 `finish` 事务写入的收尾日志。 */
	shellEntries: string[];
};

const redactNote = mapShared((note: { text: string; author: string }) => ({
	text: note.text,
}));

/**
 * 创建注册 `NoteStore`、`Notes` 与 `ShellRunner` 的示范切面。
 */
export function createRemoteDemoFacet() {
	return defineFacet<AppPrincipal>((host) => {
		host.serve(NoteStore, (_, self) => {
			const doc = self.document(NotesDoc);
			return {
				notes: self.derive([doc], ([d]) => d.list),
				add: async (note, ctx) => {
					await doc.change((draft) => void draft.list.push(note), ctx);
					return null;
				},
			};
		});

		// 远程工厂为每个 principal 构造专属视图：admit 决定授予哪些 ticks。
		host.serve(
			Notes,
			({ session }, principal, _admitted, self) => {
				const store = self.get(NoteStore, { session });
				return {
					notes: self.derive([store.notes], ([list]) => redactNote(list)),
					count: self.derive([store.notes], ([list]) => list.length),
					authored: () => store.notes,
					add: async ({ text }, ctx) =>
						store.add({ text, author: principal.kind }, ctx),
				};
			},
			{
				admit: (_params, principal) =>
					constant(
						principal.kind === "guest"
							? allow({})
							: allow({ granted: ["author"] }),
					),
			},
		);

		// 作业执行：start（意图事务）→ run（事务外执行副作用）→ finish（收尾事务）。
		host.serve(ShellRunner, (_, self) => {
			const entries = self.document(ShellEntriesDoc);
			const shell = self.job(ShellJob, {
				run: async ({ command, steps }, ctx) => {
					let output = "";
					try {
						for (let step = 1; step <= steps; step++) {
							await sleep(20, ctx);
							output += `${command}#${step}\n`;
							await ctx.state.change((draft) => {
								draft.output = output;
							}, ctx);
						}
						return { exit: 0, output };
					} finally {
						// 即使被 abort 中止，finally 中仍可把最新输出刷入 state，供 finish 读取。
						await ctx.state.change((draft) => {
							draft.output = output;
						}, ctx);
					}
				},
				finish: async (outcome, tx) => {
					const lines = outcome.state.output.split("\n").filter(Boolean).length;
					const summary =
						outcome.kind === "done"
							? `${outcome.args.command}: done (${lines} steps)`
							: `${outcome.args.command}: aborted (${lines} steps)`;
					(await tx.draft(entries)).list.push(summary);
				},
			});

			return {
				entries: self.derive([entries], ([d]) => d.list),
				runCommand: async ({ command, steps, requestId }, ctx) =>
					(await shell.start({ command, steps }, ctx, { key: requestId })).id,
				abortCommand: async ({ id }, ctx) => {
					await shell.abort(id, ctx);
					return null;
				},
			};
		});
	});
}

/**
 * 运行完整的远程身份视图（memoryLinkPair + ticks）与作业示范。
 */
export async function runRemoteJobsDemo(
	context: Context = BACKGROUND_CONTEXT,
): Promise<RemoteJobsDemoResult> {
	const server = createHost<AppPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		onError: (error) => {
			throw error;
		},
	});
	const ownerHost = createHost<AppPrincipal>({
		onError: (error) => {
			throw error;
		},
	});
	const guestHost = createHost<AppPrincipal>({
		onError: (error) => {
			throw error;
		},
	});

	try {
		await server.load(
			[{ name: "@example/remote-demo", facet: createRemoteDemoFacet() }],
			context,
		);

		// 用 memoryLinkPair 分别连接 owner 与 guest 两个客户端宿主，由服务端在 accept 时盖上身份。
		const [ownerUp, ownerDown] = memoryLinkPair();
		server.accept(ownerUp, { principal: { kind: "owner" } }, context);
		ownerHost.connect(ownerDown, { principal: { kind: "server" } }, context);
		await ownerHost.load([], context);

		const [guestUp, guestDown] = memoryLinkPair();
		server.accept(
			guestUp,
			{ principal: { kind: "guest", session: "S1" } },
			context,
		);
		guestHost.connect(guestDown, { principal: { kind: "server" } }, context);
		await guestHost.load([], context);

		const ownerNotes = await ownerHost.get(Notes, { session: "S1" }, context);
		const guestNotes = await guestHost.get(Notes, { session: "S1" }, context);
		const ownerGranted = [...ownerNotes.granted];
		const guestGranted = [...guestNotes.granted];
		const guestCanAdd = guestNotes.add !== undefined;

		// owner 通过远程活引用写入，guest 无需轮询即可在链接上收到脱敏副本。
		await ownerNotes.add?.({ text: "hello chord" }, context);
		await sleep(30, context);
		const guestNotesSnapshot = [...guestNotes.notes.value];

		ownerNotes.release();
		guestNotes.release();

		// 演示作业（Job）：幂等 key 去重、concurrency: 1 并发拒绝与 abort 中止收尾。
		const runner = await server.get(ShellRunner, {}, context);
		const runId = await runner.runCommand(
			{ command: "test", steps: 3, requestId: "req-1" },
			context,
		);
		const sameRunId = await runner.runCommand(
			{ command: "test", steps: 3, requestId: "req-1" },
			context,
		);
		const dedupedSameId = runId === sameRunId;

		let secondRefused = false;
		try {
			await runner.runCommand(
				{ command: "lint", steps: 1, requestId: "req-2" },
				context,
			);
		} catch {
			secondRefused = true;
		}

		// 等待首个任务正常完成。
		await sleep(120, context);

		// 启动一个长任务并在中途 abort，验证 finish 事务记录了中断与已保留步数。
		const longId = await runner.runCommand(
			{ command: "watch", steps: 20, requestId: "req-3" },
			context,
		);
		await sleep(50, context);
		await runner.abortCommand({ id: longId }, context);
		await sleep(60, context);

		const shellEntries = [...runner.entries.value];
		runner.release();

		return {
			ownerGranted,
			guestGranted,
			guestCanAdd,
			guestNotes: guestNotesSnapshot,
			dedupedSameId,
			secondRefused,
			shellEntries,
		};
	} finally {
		await ownerHost.close(context);
		await guestHost.close(context);
		await server.close(context);
	}
}

// ============================================================================
// 练习部分：BuildRunner（远程权限视图 + Link 同步 + 构建作业）
// ============================================================================

/** 构建作业的运行态文档（练习用）。 */
export const BuildStateDoc = defineDocument("example.build.state", {
	schema: obj({ completedSteps: int() }),
	version: 1,
	initial: () => ({ completedSteps: 0 }),
});

/** 构建作业定义（练习用）：同一时刻仅允许 1 个构建作业。 */
export const BuildJob = defineJob("example.build", {
	version: 1,
	args: obj({ target: str(), steps: int() }),
	result: obj({ target: str(), completedSteps: int() }),
	state: BuildStateDoc,
	concurrency: 1,
});

/** 构建结果日志文档（练习用）。 */
export const BuildLogsDoc = defineDocument("example.build.logs", {
	schema: obj({ list: arr(str()) }),
	version: 1,
	initial: () => ({ list: [] }),
});

/** 本地共享构建存储（练习用）。 */
export const BuildStore = local("example.build-store", {
	version: 1,
	params: {},
	members: {
		logs: arr(str()),
		trigger: method(
			obj({ target: str(), steps: int(), requestId: str() }),
			str(),
		),
		cancel: method(obj({ id: str() })),
	},
});

/**
 * 远程构建室合约（练习用）：
 * 所有调用方都可实时观测 `logs`；
 * 仅被授予 `operator` 权限的 `owner` 才能调用 `trigger` 与 `cancel`。
 */
export const BuildRoom = remote("example.build-room", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: {
		logs: arr(str()),
	},
	methods: {
		trigger: method(
			obj({ target: str(), steps: int(), requestId: str() }),
			str(),
		),
		cancel: method(obj({ id: str() })),
	},
	ticks: {
		operator: { gives: ["trigger", "cancel"] },
	},
});

/** 练习流程（BuildRunner）的结构化运行结果。 */
export type BuildExerciseResult = {
	/** `guest` 是否被禁止调用 `trigger`（预期 `false`）。 */
	guestCanTrigger: boolean;
	/** 相同 `requestId` 重复触发是否返回同一任务 ID。 */
	dedupedSameId: boolean;
	/** `guest` 通过远程链接实时同步到的最终构建日志（包含 1 条 done 与 1 条 aborted）。 */
	guestLogs: string[];
};

/**
 * 创建注册 `BuildStore` 与 `BuildRoom` 的练习切面。
 */
export function createBuildFacet() {
	return defineFacet<AppPrincipal>((host) => {
		// 1. 注册 BuildStore：
		//    - 领取 `BuildLogsDoc` 并用 `self.job(BuildJob, { run, finish })` 定义构建作业：
		//      `run` 循环 `steps` 次，每次 `await sleep(20, ctx)` 后将 `completedSteps` 写入 `ctx.state`；
		//      `finish` 按 `outcome.kind === "done"` 写入 `${target}: done (${completedSteps})`
		//      或 `${target}: aborted (${completedSteps})` 到 `BuildLogsDoc`；
		//    - `trigger({ target, steps, requestId }, ctx)` 调用 `job.start({ target, steps }, ctx, { key: requestId })` 返回 `id`；
		//    - `cancel({ id }, ctx)` 调用 `job.abort(id, ctx)`。
		host.serve(BuildStore, (_, self) => {
			const logs = self.document(BuildLogsDoc);
			const build = self.job(BuildJob, {
				run: async ({ target, steps }, ctx) => {
					let completedSteps = 0;
					try {
						for (let step = 1; step <= steps; step++) {
							await sleep(20, ctx);
							completedSteps = step;
							await ctx.state.change((draft) => {
								draft.completedSteps = completedSteps;
							}, ctx);
						}
						return { target, completedSteps };
					} finally {
						await ctx.state.change((draft) => {
							draft.completedSteps = completedSteps;
						}, ctx);
					}
				},
				finish: async (outcome, tx) => {
					const line =
						outcome.kind === "done"
							? `${outcome.args.target}: done (${outcome.state.completedSteps})`
							: `${outcome.args.target}: aborted (${outcome.state.completedSteps})`;
					(await tx.draft(logs)).list.push(line);
				},
			});

			return {
				logs: self.derive([logs], ([d]) => d.list),
				trigger: async ({ target, steps, requestId }, ctx) =>
					(await build.start({ target, steps }, ctx, { key: requestId })).id,
				cancel: async ({ id }, ctx) => {
					await build.abort(id, ctx);
					return null;
				},
			};
		});

		// 2. 注册 BuildRoom（远程合约）：
		//    - 复用 `self.get(BuildStore, {})` 暴露 `logs`、`trigger`、`cancel`；
		//    - 在 `admit` 中：仅 `principal.kind === "owner"` 返回 `allow({ granted: ["operator"] })`，
		//      其余身份返回 `allow({})`。
		host.serve(
			BuildRoom,
			(_, _principal, _admitted, self) => {
				const store = self.get(BuildStore, {});
				return {
					logs: store.logs,
					trigger: (args, ctx) => store.trigger(args, ctx),
					cancel: (args, ctx) => store.cancel(args, ctx),
				};
			},
			{
				admit: (_params, principal) =>
					constant(
						principal.kind === "owner"
							? allow({ granted: ["operator"] })
							: allow({}),
					),
			},
		);
	});
}

/**
 * 运行远程构建室练习流程：验证权限裁剪、幂等去重、跨链接同步与任务中止。
 */
export async function runRemoteBuildExercise(
	context: Context = BACKGROUND_CONTEXT,
): Promise<BuildExerciseResult> {
	// 1. 创建服务端 Host（`address: Server()`, `principal: { kind: "server" }`）加载 `createBuildFacet()`，
	//    再分别用 `memoryLinkPair()` 连接 `owner` 与 `guest` 两个客户端 Host；
	const server = createHost<AppPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		onError: (error) => {
			throw error;
		},
	});
	const ownerHost = createHost<AppPrincipal>({
		onError: (error) => {
			throw error;
		},
	});
	const guestHost = createHost<AppPrincipal>({
		onError: (error) => {
			throw error;
		},
	});

	try {
		await server.load(
			[{ name: "@example/build-runner", facet: createBuildFacet() }],
			context,
		);

		const [ownerUp, ownerDown] = memoryLinkPair();
		server.accept(ownerUp, { principal: { kind: "owner" } }, context);
		ownerHost.connect(ownerDown, { principal: { kind: "server" } }, context);
		await ownerHost.load([], context);

		const [guestUp, guestDown] = memoryLinkPair();
		server.accept(
			guestUp,
			{ principal: { kind: "guest", session: "G1" } },
			context,
		);
		guestHost.connect(guestDown, { principal: { kind: "server" } }, context);
		await guestHost.load([], context);

		// 2. 分别获取 `BuildRoom` 远程活引用，确认 `guest.trigger === undefined`；
		const ownerRoom = await ownerHost.get(BuildRoom, {}, context);
		const guestRoom = await guestHost.get(BuildRoom, {}, context);
		const guestCanTrigger = guestRoom.trigger !== undefined;

		// 3. 用 `owner` 连续两次以相同 `requestId: "b1"` 触发 `{ target: "web", steps: 2 }` 验证去重，
		//    等待任务完成（约 100ms）；
		const firstId = await ownerRoom.trigger?.(
			{ target: "web", steps: 2, requestId: "b1" },
			context,
		);
		const secondId = await ownerRoom.trigger?.(
			{ target: "web", steps: 2, requestId: "b1" },
			context,
		);
		const dedupedSameId = firstId !== undefined && firstId === secondId;
		await sleep(100, context);

		// 4. 再触发长任务 `{ target: "cli", steps: 20, requestId: "b2" }`，等待约 45ms 后调用 `cancel`，
		//    再等待约 60ms 让 `finish` 事务同步到 `guest`，读取 `guest.logs.value` 并关闭所有宿主。
		const longId = await ownerRoom.trigger?.(
			{ target: "cli", steps: 20, requestId: "b2" },
			context,
		);
		await sleep(45, context);
		if (longId !== undefined) {
			await ownerRoom.cancel?.({ id: longId }, context);
		}
		await sleep(60, context);

		const guestLogs = [...guestRoom.logs.value];
		ownerRoom.release();
		guestRoom.release();

		return {
			guestCanTrigger,
			dedupedSameId,
			guestLogs,
		};
	} finally {
		await ownerHost.close(context);
		await guestHost.close(context);
		await server.close(context);
	}
}
