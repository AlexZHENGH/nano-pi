import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { ExtensionNotificationType, ExtensionUIContext } from "../core/extensions.ts";
import type { AgentSession } from "../core/session.ts";

/** `--mode rpc` 接收的 NDJSON 命令联合类型（对齐官方 `pi-coding-agent` 核心协议）。 */
export type RpcCommand =
	| { id?: string; type: "get_state" }
	| { id?: string; type: "prompt"; message: string }
	| { id?: string; type: "abort" }
	| { id?: string; type: "compact"; customInstructions?: string };

/** `get_state` 命令返回的结构化会话状态快照。 */
export type RpcSessionState = {
	model: {
		id: string;
		provider: string;
		api: string;
	};
	isStreaming: boolean;
	sessionFile?: string;
	messageCount: number;
	activeTools: string[];
};

/** `--mode rpc` 针对单条命令返回的响应帧。 */
export type RpcResponse =
	| {
			id?: string;
			type: "response";
			command: string;
			success: true;
			data?: unknown;
	  }
	| {
			id?: string;
			type: "response";
			command: string;
			success: false;
			error: string;
	  };

/** 扩展通过 `ctx.ui` 触发的单向 UI 通知帧（与官方 `RpcExtensionUIRequest` 对齐）。 */
export type RpcExtensionUIRequest =
	| {
			type: "extension_ui_request";
			id: string;
			method: "setStatus";
			statusKey: string;
			statusText: string | undefined;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "notify";
			message: string;
			notifyType: ExtensionNotificationType;
	  };

/** `--mode rpc` 的输入输出流配置（默认接 `process.stdin` / `process.stdout`，测试时可注入内存流）。 */
export type RpcModeOptions = {
	input?: Readable;
	output?: Writable;
};

/** 将任意可序列化对象作为单行 NDJSON 写入输出流。 */
export function writeNdjson(output: Writable, payload: unknown): void {
	output.write(`${JSON.stringify(payload)}\n`);
}

/**
 * 构造 RPC 模式下的宿主 `ExtensionUIContext`：
 * 将扩展的 `ctx.ui.setStatus()` 与 `ctx.ui.notify()` 翻译为 `extension_ui_request` NDJSON 帧推送给宿主进程。
 */
export function createRpcUIContext(output: Writable): ExtensionUIContext {
	return {
		setStatus(statusKey, statusText) {
			writeNdjson(output, {
				type: "extension_ui_request",
				id: randomUUID(),
				method: "setStatus",
				statusKey,
				statusText,
			} satisfies RpcExtensionUIRequest);
		},
		notify(message, notifyType = "info") {
			writeNdjson(output, {
				type: "extension_ui_request",
				id: randomUUID(),
				method: "notify",
				message,
				notifyType,
			} satisfies RpcExtensionUIRequest);
		},
	};
}

/**
 * 分发并处理单条 RPC 命令，返回对应的 `RpcResponse`：
 * - `get_state`：返回 `RpcSessionState`（`model`、`isStreaming`、`sessionFile`、`messageCount`、`activeTools`）；
 * - `prompt`：校验 `command.message` 非空后立即异步启动 `session.prompt(command.message)` 并先返回 `success: true`
 *   （运行期间的事件通过 `session.subscribe()` 实时推送给宿主）；
 * - `abort`：调用 `session.abort()` 并返回 `success: true`；
 * - `compact`：调用 `await session.compact(command.customInstructions)` 并把结果放在 `data` 中返回；
 * - 未知命令或执行报错：捕获异常并返回 `{ id, type: "response", command, success: false, error }`。
 */
export async function handleRpcCommand(
	session: AgentSession,
	command: RpcCommand,
): Promise<RpcResponse> {
	const id = command.id;
	const type = (command as { type?: unknown }).type;
	const commandName = typeof type === "string" ? type : "unknown";

	try {
		if (command.type === "get_state") {
			const data: RpcSessionState = {
				model: {
					id: session.agent.state.model.id,
					provider: session.agent.state.model.provider,
					api: session.agent.state.model.api,
				},
				isStreaming: session.agent.state.isStreaming,
				sessionFile: session.sessionManager.getSessionFile(),
				messageCount: session.messages.length,
				activeTools: session.getActiveToolNames(),
			};
			return { id, type: "response", command: "get_state", success: true, data };
		}

		if (command.type === "prompt") {
			if (!command.message || typeof command.message !== "string") {
				return {
					id,
					type: "response",
					command: "prompt",
					success: false,
					error: "prompt 命令缺少非空 message 字符串",
				};
			}
			// 立即返回命令受理回执，后台异步推进 prompt，期间通过 subscribe 实时推流事件。
			void session.prompt(command.message).catch(() => {
				// 运行期错误已由 Agent 转为事件流推送，避免未捕获 Promise rejection 终止进程。
			});
			return { id, type: "response", command: "prompt", success: true };
		}

		if (command.type === "abort") {
			session.abort();
			return { id, type: "response", command: "abort", success: true };
		}

		if (command.type === "compact") {
			const data = await session.compact(command.customInstructions);
			return { id, type: "response", command: "compact", success: true, data };
		}

		return {
			id,
			type: "response",
			command: commandName,
			success: false,
			error: `不支持的 RPC 命令：${commandName}`,
		};
	} catch (error) {
		return {
			id,
			type: "response",
			command: commandName,
			success: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

/**
 * 以长连接 NDJSON `--mode rpc` 模式运行 `AgentSession`：
 * 1. 订阅 `session.subscribe()`，将全部流式与工具事件实时编码为 NDJSON 推送到 `output`；
 * 2. 通过 `session.bindExtensions({ uiContext: createRpcUIContext(output) })` 激活扩展并把 `ctx.ui` 转发为 `extension_ui_request`；
 * 3. 逐行读取 `input` 的 JSON 命令，交给 `handleRpcCommand()` 处理并写回 `RpcResponse`，直到 `input` 关闭。
 */
export async function runRpcMode(
	session: AgentSession,
	options: RpcModeOptions = {},
): Promise<void> {
	const input = options.input ?? process.stdin;
	const output = options.output ?? process.stdout;

	const unsubscribe = session.subscribe((event) => {
		writeNdjson(output, event);
	});

	let rl: ReturnType<typeof createInterface> | undefined;
	try {
		await session.bindExtensions({
			uiContext: createRpcUIContext(output),
		});

		// 在 bindExtensions() 完成后再挂载 readline，避免启动期间已写入 stdin 缓冲区的前置命令被提前消费丢失。
		rl = createInterface({
			input,
			terminal: false,
		});

		for await (const rawLine of rl) {
			const trimmed = rawLine.trim();
			if (!trimmed) {
				continue;
			}
			let parsed: RpcCommand;
			try {
				parsed = JSON.parse(trimmed) as RpcCommand;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				writeNdjson(output, {
					type: "response",
					command: "parse",
					success: false,
					error: `无效的 JSON 命令：${message}`,
				} satisfies RpcResponse);
				continue;
			}

			const response = await handleRpcCommand(session, parsed);
			writeNdjson(output, response);
		}
	} finally {
		rl?.close();
		unsubscribe();
	}
}
