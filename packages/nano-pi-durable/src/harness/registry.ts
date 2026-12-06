import type { Tool } from "nano-pi-ai";
import { compile, type Schema, type Validator } from "nano-pi-schema";
import { errorMessage } from "../errors.ts";
import { CompactionTask } from "./compaction.ts";
import { GenerationTask } from "./generation.ts";
import { runBeforeToolHooks, ToolTask } from "./tool.ts";
import type {
	AnyTask,
	AnyToolRegistration,
	BeforeToolHook,
	Extension,
	HooksOf,
	PromptSection,
	Registry,
	RegistrySnapshot,
	ToolCallInvocation,
	ToolExecutionApi,
	ToolExecutionResult,
} from "./types.ts";

const SECTION_KEY = /^[a-z][a-z0-9_-]*$/;
const INSTRUCTIONS_KEY = "instructions";

/** 所有注册表默认内置的核心任务定义。 */
export const BUILTIN_TASKS: readonly AnyTask[] = [GenerationTask, ToolTask, CompactionTask];

/**
 * 不可变的已发布注册表状态快照（实现结构与官方 `pi-durable` 一致）。
 *
 * 不可变性并非只靠 TS `readonly`，而是由三层机制共同保证：
 * 1. 写时复制（运行时）：`RegistryImpl` 每次 `install()`/`uninstall()` 都构造全新实例替换 `#current`，从不原地修改旧快照；
 * 2. 私有字段封装（运行时）：状态全部存于 ES `#` 私有字段且无任何写方法，外部无法绕过接口访问内部 `Map`；
 * 3. `readonly` 契约（编译期）：通过 `readonly` / `ReadonlyMap` / `readonly T[]` 防止内部误写和调用方修改返回值
 *    （未调用 `Object.freeze`，`installed()` 沿用官方实现直接返回 `#extensions` 引用）。
 */
class RegistryState<ToolDef extends AnyToolRegistration> implements RegistrySnapshot<ToolDef> {
	// 用数组保持稳定的安装顺序（决定提示词段落与工具列表顺序以利 Prompt Cache、钩子链执行顺序，
	// 以及官方 `pi-durable` 中 `wraps` 包装层的先后次序）；同时让 `installed()` 零转换直接返回。
	readonly #extensions: readonly Extension<ToolDef>[];
	// 配套索引表，使 `extension(name)` 按名查询保持 O(1)。
	readonly #byName: ReadonlyMap<string, Extension<ToolDef>>;
	readonly #toolsByName: ReadonlyMap<string, ToolDef>;
	readonly #tasks: ReadonlyMap<string, AnyTask>;

	constructor(extensions: readonly Extension<ToolDef>[]) {
		this.#extensions = extensions;
		this.#byName = new Map(extensions.map((extension) => [extension.name, extension]));

		const toolsByName = new Map<string, ToolDef>();
		for (const extension of extensions) {
			for (const tool of extension.tools ?? []) {
				if (toolsByName.has(tool.name)) {
					throw new Error(`工具 "${tool.name}" 已被其他扩展注册。`);
				}
				toolsByName.set(tool.name, tool);
			}
		}
		this.#toolsByName = toolsByName;

		const tasks = new Map<string, AnyTask>();
		for (const task of BUILTIN_TASKS) {
			tasks.set(task.kind, task);
		}
		for (const extension of extensions) {
			for (const task of extension.tasks ?? []) {
				if (tasks.has(task.kind)) {
					throw new Error(`扩展 "${extension.name}" 试图重复注册任务 "${task.kind}"。`);
				}
				tasks.set(task.kind, task);
			}
		}
		this.#tasks = tasks;
	}

	installed(): readonly Extension<ToolDef>[] {
		return this.#extensions;
	}

	extension(name: string): Extension<ToolDef> | undefined {
		return this.#byName.get(name);
	}

	tools(): readonly { readonly extension: Extension<ToolDef>; readonly tool: ToolDef }[] {
		return this.#extensions.flatMap((extension) =>
			(extension.tools ?? []).map((tool) => ({ extension, tool })),
		);
	}

	tool(name: string): ToolDef | undefined {
		return this.#toolsByName.get(name);
	}

	sections(): readonly {
		readonly extension: Extension<ToolDef>;
		readonly section: PromptSection;
	}[] {
		return this.#extensions.flatMap((extension) =>
			(extension.sections ?? []).map((section) => ({ extension, section })),
		);
	}

	hooksFor<K extends AnyTask>(task: K): readonly Partial<HooksOf<K>>[] {
		const matched: Partial<HooksOf<K>>[] = [];
		for (const extension of this.#extensions) {
			for (const registration of extension.hooks ?? []) {
				if (registration.task === task.kind) {
					matched.push(registration.handlers as Partial<HooksOf<K>>);
				}
			}
		}
		return matched;
	}

	aiTools(): Tool[] {
		return [...this.#toolsByName.values()].map((tool) => ({
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
		}));
	}

	tasks(): readonly AnyTask[] {
		return [...this.#tasks.values()];
	}

	task(kind: string): AnyTask | undefined {
		return this.#tasks.get(kind);
	}
}

/** 校验单个扩展内部的工具名与段落键唯一性。 */
function validateExtension(extension: Extension): void {
	const toolNames = new Set<string>();
	for (const tool of extension.tools ?? []) {
		if (toolNames.has(tool.name)) {
			throw new Error(`扩展 "${extension.name}" 中存在重复的工具名 "${tool.name}"。`);
		}
		toolNames.add(tool.name);
	}
	const sectionKeys = new Set<string>();
	for (const { key } of extension.sections ?? []) {
		if (!SECTION_KEY.test(key)) {
			throw new TypeError(`Prompt section key ${JSON.stringify(key)} 必须匹配 ${SECTION_KEY}`);
		}
		if (key === INSTRUCTIONS_KEY) {
			throw new Error(`Prompt section key "${key}" 保留给 Agent 指令，不能由扩展占用。`);
		}
		if (sectionKeys.has(key)) {
			throw new Error(`扩展 "${extension.name}" 中存在重复的段落键 "${key}"。`);
		}
		sectionKeys.add(key);
	}
}

/**
 * 可变注册表壳层：对外提供 `install()`/`uninstall()`，内部持有最新一份不可变 `RegistryState`。
 *
 * 每次变更都先基于 `installed()` 派生新数组，再通过 `#publish()` 原子替换为新快照，
 * 保证已通过 `snapshot()` 取出旧引用的执行中回合不受并发变更影响。
 */
class RegistryImpl<ToolDef extends AnyToolRegistration> implements Registry<ToolDef> {
	#current = new RegistryState<ToolDef>([]);
	readonly #listeners = new Set<() => void>();

	snapshot(): RegistrySnapshot<ToolDef> {
		return this.#current;
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	install(extension: Extension<ToolDef>): void {
		validateExtension(extension);
		const current = this.#current.installed();
		const index = current.findIndex((installed) => installed.name === extension.name);
		// 新扩展追加到末尾；同名重装则原位替换，避免打乱既有安装顺序。
		const next =
			index < 0
				? [...current, extension]
				: current.map((installed, at) => (at === index ? extension : installed));
		this.#publish(next);
	}

	uninstall(extension: Extension): void {
		const current = this.#current.installed();
		if (!current.some((installed) => installed.name === extension.name)) {
			return;
		}
		this.#publish(current.filter((installed) => installed.name !== extension.name));
	}

	/**
	 * 先构造并校验下一份 `RegistryState`（工具名或任务名冲突时会在此抛错，旧快照保持完好），
	 * 构造成功后再原子替换 `#current` 并按快照顺序同步通知订阅者。
	 */
	#publish(extensions: readonly Extension<ToolDef>[]): void {
		this.#current = new RegistryState(extensions);
		// 复制一份监听器快照再遍历，允许回调执行期间安全取消订阅。
		for (const listener of [...this.#listeners]) {
			listener();
		}
	}
}

/**
 * 创建一个由应用拥有的扩展注册表。
 *
 * 新注册表默认持有 `BUILTIN_TASKS`，
 * 业务工具、系统提示段落与任务钩子通过 `registry.install(extension)` 声明式装配。
 */
export function createRegistry<
	ToolDef extends AnyToolRegistration = AnyToolRegistration,
>(): Registry<ToolDef> {
	return new RegistryImpl<ToolDef>();
}

/**
 * 按注册顺序渲染所有扩展的系统提示段落并与基础提示词拼接。
 *
 * 默认 `tag !== false` 时用 `<key>\n...\n</key>` 包裹。
 */
export function buildSystemPrompt(
	snapshot: RegistrySnapshot,
	basePrompt: string,
	conversationId: string,
): string {
	const parts: string[] = [];
	const trimmedBase = basePrompt.trim();
	if (trimmedBase) {
		parts.push(trimmedBase);
	}
	for (const { section } of snapshot.sections()) {
		const rendered = section.render({ conversationId })?.trim();
		if (!rendered) {
			continue;
		}
		if (section.tag === false) {
			parts.push(rendered);
		} else {
			parts.push(`<${section.key}>\n${rendered}\n</${section.key}>`);
		}
	}
	return parts.join("\n\n");
}

// 按工具参数 Schema 对象引用缓存编译后的校验器（与官方 pi 的 WeakMap 缓存做法一致）：
// 工具定义通常是长生命周期对象，复用可避免每次调用重复编译；扩展卸载后条目会随 Schema 被 GC 自动释放。
const toolValidatorCache = new WeakMap<object, Validator<unknown>>();

function getToolValidator(schema: Schema): Validator<unknown> {
	const cached = toolValidatorCache.get(schema);
	if (cached) {
		return cached;
	}
	const validator = compile(schema);
	toolValidatorCache.set(schema, validator);
	return validator;
}

/**
 * `ToolTask` 内部共用的单次工具执行步骤：查找工具 → `nano-pi-schema` 校验参数 → `ToolTask` 的 `beforeTool` 守卫链 → 执行工具。
 *
 * 顶层模型调用与 `api.executeTool()` 派生的嵌套子 `ToolTask` 都会进入此函数；
 * 返回值将 `ToolExecutionResult` 的 `isError` 规范化为必填布尔值，便于任务落盘或返回给父任务。
 */
export async function runRegisteredTool(
	snapshot: RegistrySnapshot,
	call: ToolCallInvocation,
	api: ToolExecutionApi,
): Promise<ToolExecutionResult & { readonly isError: boolean }> {
	// 1. 解析目标工具定义。
	const tool = snapshot.tool(call.toolName);
	if (!tool) {
		return { output: `工具 "${call.toolName}" 未注册。`, isError: true };
	}

	// 2. 用 nano-pi-schema 获取（或首次编译并缓存）参数校验器并校验入参，保证工具 execute() 收到符合静态类型的参数。
	const validator = getToolValidator(tool.parameters);
	const parsed = validator.parse(call.arguments);
	if (!parsed.ok) {
		const detail = parsed.errors.map((err) => `${err.path || "$"}: ${err.message}`).join("; ");
		return { output: `工具参数校验失败：${detail}`, isError: true };
	}

	// 3. 收集所有扩展挂在 ToolTask 上的 beforeTool 守卫并串行求值。
	const beforeToolHooks: BeforeToolHook[] = [];
	for (const handlers of snapshot.hooksFor(ToolTask)) {
		if (handlers.beforeTool) {
			beforeToolHooks.push(handlers.beforeTool);
		}
	}
	const decision = await runBeforeToolHooks(beforeToolHooks, call);
	if (!decision.allow) {
		return { output: `守卫拦截：${decision.reason}`, isError: true };
	}

	// 4. 执行工具并把 string 或 ToolExecutionResult 统一规范化。
	try {
		const raw = await tool.execute(parsed.value, api, api.signal);
		if (typeof raw === "string") {
			return { output: raw, isError: false };
		}
		const result = raw as ToolExecutionResult;
		return { output: result.output, isError: Boolean(result.isError) };
	} catch (error) {
		return { output: errorMessage(error), isError: true };
	}
}
