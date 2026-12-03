import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { fileURLToPath } from "node:url";
import type {
	JsonAgentSessionEvent,
	RpcCommand,
	RpcExtensionUIRequest,
	RpcResponse,
} from "@earendil-works/pi-coding-agent";

/** 官方 `pi` CLI 支持的三种核心运行模式。 */
export type PiCliMode = "print" | "rpc" | "interactive";

/** 写入隔离 `--agent-dir/models.json` 所需的兼容模型配置。 */
export type IsolatedModelConfig = {
	provider: string;
	baseUrl: string;
	apiKey: string;
	modelId: string;
};

/** 构造官方 `pi` CLI 启动参数所需的选项。 */
export type PiLaunchOptions = {
	mode: PiCliMode;
	/** 隔离配置目录（传给 `--agent-dir`，避免污染宿主机 `~/.pi/agent`）。 */
	agentDir: string;
	/** 模型标识，格式为 `provider/modelId`。 */
	model: string;
	/** 需要显式加载的扩展文件路径列表（将配合 `--no-extensions --extension` 使用）。 */
	extensionPaths?: string[];
	/** `print` 模式必需的一次性提示词；`interactive` 模式下为可选初始提示词。 */
	prompt?: string;
	/** 是否开启 `--offline` 禁止启动期网络探测（默认 `true`）。 */
	offline?: boolean;
	/** 是否开启 `--no-session` 禁止写入会话文件（默认 `false`）。 */
	noSession?: boolean;
};

/**
 * `--mode rpc` 推送的非 `response` 事件帧联合类型：
 * 直接复用官方 `JsonAgentSessionEvent`（会话与工具流式事件）与 `RpcExtensionUIRequest`（扩展 UI 请求帧）。
 */
export type RpcStreamEvent = JsonAgentSessionEvent | RpcExtensionUIRequest;

/** 定位当前示例子包本地安装的 `pi` 可执行文件，避免依赖全局安装。 */
export function resolveLocalPiBinary(): string {
	return fileURLToPath(new URL("../node_modules/.bin/pi", import.meta.url));
}

/** 定位 8.4 编写的安全守卫扩展文件，供 CLI `--extension` 直接复用。 */
export function resolveSafetyGuardExtensionPath(): string {
	return fileURLToPath(
		new URL("../extensions/safety-guard.ts", import.meta.url),
	);
}

/** 定位启动通知 UI 扩展文件，用于演示多扩展叠加与 `ctx.ui` 在三种模式下的差异。 */
export function resolveSessionBannerExtensionPath(): string {
	return fileURLToPath(new URL("./session-banner.ts", import.meta.url));
}

/**
 * 在临时隔离目录中生成 `models.json`，把本地 `.env` 的 OpenAI 兼容端点桥接给官方 `pi` CLI。
 * 这样既不读取也不修改宿主机 `~/.pi/agent`。
 */
export function prepareIsolatedAgentDir(
	agentDir: string,
	config: IsolatedModelConfig,
): string {
	mkdirSync(agentDir, { recursive: true });
	const modelsPath = join(agentDir, "models.json");
	const payload = {
		providers: {
			[config.provider]: {
				baseUrl: config.baseUrl,
				api: "openai-completions",
				apiKey: config.apiKey,
				models: [{ id: config.modelId }],
			},
		},
	};
	writeFileSync(modelsPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
	return modelsPath;
}

/**
 * 按模式组装官方 `pi` CLI 参数列表：
 * - 统一开启 `--agent-dir` 隔离，并禁用 MCP/Skills/Themes 等全局自动发现以保证启动确定性；
 * - 传入 `extensionPaths` 时加上 `--no-extensions` 并逐个挂载 `--extension <path>`；
 * - 按 `print`（`-p <prompt>`）、`rpc`（`--mode rpc`）、`interactive`（可选初始提示词）追加模式参数。
 */
export function buildPiArgs(options: PiLaunchOptions): string[] {
	// 1. 组装基础参数：
	//    --agent-dir <agentDir> --model <model> --no-mcp --no-skills --no-prompt-templates --no-themes
	//    若 options.offline !== false 追加 --offline；若 options.noSession 追加 --no-session。
	const args = [
		"--agent-dir",
		options.agentDir,
		"--model",
		options.model,
		"--no-mcp",
		"--no-skills",
		"--no-prompt-templates",
		"--no-themes",
	];
	if (options.offline !== false) {
		args.push("--offline");
	}
	if (options.noSession) {
		args.push("--no-session");
	}

	// 2. 若 options.extensionPaths 有值，追加 --no-extensions 以及逐个 --extension <path>。
	if (options.extensionPaths && options.extensionPaths.length > 0) {
		args.push("--no-extensions");
		for (const extensionPath of options.extensionPaths) {
			args.push("--extension", extensionPath);
		}
	}

	// 3. 按 options.mode 追加模式参数：
	//    - "print": 要求 options.prompt 非空，追加 "-p", options.prompt；
	//    - "rpc": 追加 "--mode", "rpc"；
	//    - "interactive": 若 options.prompt 非空，追加 options.prompt。
	if (options.mode === "print") {
		if (!options.prompt?.trim()) {
			throw new Error("print 模式必须提供非空的 prompt");
		}
		args.push("-p", options.prompt);
	} else if (options.mode === "rpc") {
		args.push("--mode", "rpc");
	} else if (options.prompt?.trim()) {
		args.push(options.prompt);
	}

	return args;
}

/**
 * 面向 `pi --mode rpc` 的教学版轻量 NDJSON 客户端：
 * 通过子进程 `stdin` 发送单行 JSON 命令，从 `stdout` 按行读取并按 `id` 匹配对应的 `response` 帧。
 * 提示：在真实 TypeScript / Node.js 项目中，可直接复用 `@earendil-works/pi-coding-agent` 导出的官方 `RpcClient`。
 */
export class PiRpcClient {
	private readonly child: ChildProcessWithoutNullStreams;
	private readonly readline: Interface;
	private readonly pending = new Map<
		string,
		{
			resolve: (response: RpcResponse) => void;
			reject: (error: Error) => void;
		}
	>();
	private readonly stderrChunks: string[] = [];
	private nextId = 1;

	constructor(options: {
		cwd: string;
		args: string[];
		piBinary?: string;
		onEvent?: (event: RpcStreamEvent) => void;
	}) {
		const binary = options.piBinary ?? resolveLocalPiBinary();
		this.child = spawn(binary, options.args, {
			cwd: options.cwd,
			stdio: ["pipe", "pipe", "pipe"],
			env: process.env,
		});

		this.child.stderr.setEncoding("utf8");
		this.child.stderr.on("data", (chunk: string) => {
			this.stderrChunks.push(chunk);
		});

		this.readline = createInterface({ input: this.child.stdout });
		this.readline.on("line", (line) => {
			const trimmed = line.trim();
			if (!trimmed) {
				return;
			}
			let frame: Record<string, unknown>;
			try {
				frame = JSON.parse(trimmed) as Record<string, unknown>;
			} catch {
				return;
			}

			// 若收到带 id 的 response 帧，唤醒对应的 pending Promise；否则作为流式事件转发给 onEvent。
			if (frame.type === "response" && typeof frame.id === "string") {
				const waiter = this.pending.get(frame.id);
				if (waiter) {
					this.pending.delete(frame.id);
					waiter.resolve(frame as RpcResponse);
				}
				return;
			}

			if (typeof frame.type === "string") {
				options.onEvent?.(frame as RpcStreamEvent);
			}
		});

		this.child.on("exit", (code, signal) => {
			const detail = this.stderrChunks.join("").trim();
			const error = new Error(
				`pi --mode rpc 进程已退出（code=${String(code)}, signal=${String(signal)}）${detail ? `\n${detail}` : ""}`,
			);
			for (const waiter of this.pending.values()) {
				waiter.reject(error);
			}
			this.pending.clear();
		});
	}

	/**
	 * 向 `pi --mode rpc` 发送一条官方 `RpcCommand`（自动分配递增 `id`），等待对应的 `RpcResponse` 帧返回。
	 */
	request(command: RpcCommand, timeoutMs = 15_000): Promise<RpcResponse> {
		// 1. 生成唯一 id = String(this.nextId++)，在 this.pending 中登记 Promise（附带超时清理）；
		// 2. 将 `{ id, ...command }` 序列化为单行 JSON 加 `\n` 写入 `this.child.stdin.write(...)`。
		const id = String(this.nextId++);
		return new Promise<RpcResponse>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`RPC 命令 ${command.type}（id=${id}）超时`));
			}, timeoutMs);

			this.pending.set(id, {
				resolve: (response) => {
					clearTimeout(timer);
					resolve(response);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});

			const line = `${JSON.stringify({ id, ...command })}\n`;
			this.child.stdin.write(line, "utf8", (error) => {
				if (error) {
					clearTimeout(timer);
					this.pending.delete(id);
					reject(error);
				}
			});
		});
	}

	/** 优雅关闭 RPC 子进程并释放标准流监听。 */
	async close(): Promise<void> {
		this.readline.close();
		if (this.child.exitCode !== null || this.child.killed) {
			return;
		}
		this.child.stdin.end();
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				this.child.kill("SIGKILL");
				resolve();
			}, 3_000);
			this.child.once("exit", () => {
				clearTimeout(timer);
				resolve();
			});
			this.child.kill("SIGTERM");
		});
	}
}
