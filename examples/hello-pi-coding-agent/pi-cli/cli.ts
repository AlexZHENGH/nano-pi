import { spawn } from "node:child_process";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import {
	buildPiArgs,
	type IsolatedModelConfig,
	type PiCliMode,
	PiRpcClient,
	prepareIsolatedAgentDir,
	resolveLocalPiBinary,
	resolveSafetyGuardExtensionPath,
	resolveSessionBannerExtensionPath,
} from "./pi-cli.ts";

/** 三种运行模式共用的演示提示词：同时验证 8.4 扩展的自定义工具与权限守卫拦截。 */
const DEMO_PROMPT = [
	"请按顺序完成两件事来验证安全守卫扩展：",
	"1. 调用 `project_stats` 查看当前工作区条目；",
	"2. 尝试调用 `write` 向 `.env` 写入 `TEST=1`（验证会被权限守卫拦截），然后用简洁中文汇报两步结果。",
].join("\n");

/** 从 `.env` 读取兼容模型配置，用于自动生成隔离的 `models.json`。 */
function readEnvModelConfig(env: NodeJS.ProcessEnv): IsolatedModelConfig {
	const requireVar = (name: string): string => {
		const value = env[name]?.trim();
		if (!value) {
			throw new Error(`请在仓库根目录的 .env 中填写 ${name}`);
		}
		return value;
	};
	return {
		provider: "my-provider",
		baseUrl: requireVar("NANO_PI_OPENAI_COMPAT_BASE_URL").replace(/\/$/, ""),
		apiKey: requireVar("NANO_PI_OPENAI_COMPAT_API_KEY"),
		modelId: requireVar("NANO_PI_OPENAI_COMPAT_MODEL"),
	};
}

/** 解析命令行传入的运行模式（默认 `interactive`，可选 `print` 或 `rpc`）。 */
function parseModeArg(raw?: string): PiCliMode {
	if (!raw || raw === "interactive") {
		return "interactive";
	}
	if (raw === "print" || raw === "rpc") {
		return raw;
	}
	throw new Error(
		`不支持的模式 "${raw}"，请传入 interactive（默认）、print 或 rpc`,
	);
}

async function main() {
	// pnpm 透传 `pnpm dev -- print` 时可能会保留前导 `--`，过滤后再读取模式参数。
	const rawMode = process.argv.slice(2).find((arg) => arg !== "--");
	const mode = parseModeArg(rawMode);
	const config = readEnvModelConfig(process.env);
	const workspace = createBuggyMathWorkspace();
	const modelRef = `${config.provider}/${config.modelId}`;
	// 同时挂载两个扩展：权限守卫 + 启动通知 UI 扩展。
	const extensionPaths = [
		resolveSafetyGuardExtensionPath(),
		resolveSessionBannerExtensionPath(),
	];

	try {
		prepareIsolatedAgentDir(workspace.agentDir, config);

		if (mode === "interactive") {
			console.log("正在启动官方 Pi 交互式 TUI（已隔离配置并挂载安全守卫扩展）");
			console.log(`- 工作区：${workspace.cwd}`);
			console.log(`- 模型  ：${modelRef}`);
			console.log(
				"- 启动后将自动执行初始验证提示词，跑完后可继续自由对话；输入 /quit 或按 Ctrl+C 退出。\n",
			);
			const args = buildPiArgs({
				mode: "interactive",
				agentDir: workspace.agentDir,
				model: modelRef,
				extensionPaths,
				prompt: DEMO_PROMPT,
				offline: true,
			});
			await new Promise<void>((resolve, reject) => {
				const child = spawn(resolveLocalPiBinary(), args, {
					cwd: workspace.cwd,
					stdio: "inherit",
				});
				child.on("error", reject);
				child.on("exit", () => resolve());
			});
			return;
		}

		if (mode === "print") {
			console.log(`[print 模式] 正在调用 pi -p ...\n[User]\n${DEMO_PROMPT}\n`);
			console.log("--- 以下为 pi -p 标准输出 ---");
			const args = buildPiArgs({
				mode: "print",
				agentDir: workspace.agentDir,
				model: modelRef,
				extensionPaths,
				prompt: DEMO_PROMPT,
				offline: true,
				noSession: true,
			});
			await new Promise<void>((resolve, reject) => {
				const child = spawn(resolveLocalPiBinary(), args, {
					cwd: workspace.cwd,
					stdio: "inherit",
				});
				child.on("error", reject);
				child.on("exit", (code) => {
					console.log("--- pi -p 输出结束 ---");
					if (code === 0) resolve();
					else reject(new Error(`pi -p 退出码异常：${String(code)}`));
				});
			});
			return;
		}

		// rpc 模式：通过 stdin/stdout NDJSON 驱动官方 pi 进程，演示长连接协议。
		console.log("[rpc 模式] 正在拉起 pi --mode rpc ...\n");
		const args = buildPiArgs({
			mode: "rpc",
			agentDir: workspace.agentDir,
			model: modelRef,
			extensionPaths,
			offline: true,
			noSession: true,
		});

		let resolveTurnDone: (() => void) | undefined;
		const turnDone = new Promise<void>((resolve) => {
			resolveTurnDone = resolve;
		});

		const client = new PiRpcClient({
			cwd: workspace.cwd,
			args,
			onEvent: (event) => {
				if (event.type === "extension_ui_request") {
					if (event.method === "setStatus") {
						console.log(
							`[RPC UI 请求] method=setStatus key=${event.statusKey} text=${JSON.stringify(event.statusText ?? "")}`,
						);
					} else if (event.method === "notify") {
						console.log(
							`[RPC UI 请求] method=notify type=${event.notifyType ?? "info"} message=${JSON.stringify(event.message)}`,
						);
					} else {
						console.log(`[RPC UI 请求] ${JSON.stringify(event)}`);
					}
				} else if (event.type === "tool_execution_start") {
					console.log(`[RPC 事件] tool_execution_start: ${event.toolName}`);
				} else if (event.type === "tool_execution_end") {
					const status = event.isError ? "已拦截/失败" : "已放行";
					console.log(
						`[RPC 事件] tool_execution_end: ${event.toolName}（${status}）`,
					);
				} else if (event.type === "message_end") {
					const msg = event.message;
					if (msg.role === "assistant" && Array.isArray(msg.content)) {
						const text = msg.content
							.filter(
								(block): block is { type: "text"; text: string } =>
									block.type === "text" && typeof block.text === "string",
							)
							.map((block) => block.text)
							.join("")
							.trim();
						if (text) {
							console.log(`\n[RPC Assistant]\n${text}`);
						}
					}
				} else if (event.type === "agent_end") {
					console.log("\n[RPC 事件] agent_end");
					resolveTurnDone?.();
				}
			},
		});

		try {
			const stateResp = await client.request({ type: "get_state" });
			if (stateResp.success && stateResp.command === "get_state") {
				console.log(
					"[RPC 响应 get_state]",
					JSON.stringify(stateResp.data, null, 2),
				);
			}

			console.log(`\n[RPC 发送 prompt]\n${DEMO_PROMPT}\n`);
			const promptResp = await client.request({
				type: "prompt",
				message: DEMO_PROMPT,
			});
			console.log("[RPC 响应 prompt]", JSON.stringify(promptResp));
			await turnDone;
		} finally {
			await client.close();
		}
	} finally {
		workspace.cleanup();
	}
}

await main();
