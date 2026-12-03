import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import {
	createAgentSession,
	DefaultResourceLoader,
	parseCliArgs,
	runPrintMode,
	runRpcMode,
	SettingsManager,
} from "nano-pi-coding-agent";
import { describe, expect, it } from "vitest";
import safetyGuardExtension from "../extensions/safety-guard.ts";
import sessionBannerExtension from "../extensions/session-banner.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import {
	createScriptedStream,
	createTestModel,
	makeAssistantMessage,
} from "../shared/scripted-stream.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));
const cliEntryPath = fileURLToPath(
	new URL("../../../packages/nano-pi-coding-agent/src/cli.ts", import.meta.url),
);

/** 从内存输出流读取当前已写入的全部文本。 */
function collectStream(stream: PassThrough): () => string {
	let buffer = "";
	stream.setEncoding("utf8");
	stream.on("data", (chunk: string) => {
		buffer += chunk;
	});
	return () => buffer;
}

describe("nano-pi-coding-agent 无头 CLI 与 RPC 模式", () => {
	it.skip("parseCliArgs() 正确解析 print / json / rpc 模式、重复扩展与裁剪参数以及位置提示词", () => {
		const printArgs = parseCliArgs(
			[
				"--",
				"-p",
				"--no-session",
				"-e",
				"./ext-a.ts",
				"--extension",
				"./ext-b.ts",
				"--exclude-tool",
				"write",
				"检查",
				"math.js",
			],
			{ cwd: "/tmp/demo", agentDir: "/tmp/agent" },
		);
		expect(printArgs.mode).toBe("text");
		expect(printArgs.print).toBe(true);
		expect(printArgs.noSession).toBe(true);
		expect(printArgs.extensions).toEqual(["./ext-a.ts", "./ext-b.ts"]);
		expect(printArgs.excludeTools).toEqual(["write"]);
		expect(printArgs.prompt).toBe("检查 math.js");

		const rpcArgs = parseCliArgs(["--mode", "rpc", "--offline"], {
			cwd: "/tmp/demo",
			agentDir: "/tmp/agent",
		});
		expect(rpcArgs.mode).toBe("rpc");
		expect(rpcArgs.offline).toBe(true);

		expect(() => parseCliArgs(["--mode", "unknown"])).toThrow();
	});

	it.skip("runPrintMode() 支持 text 与 json 两种无头输出，且 ctx.hasUI === false", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const settingsManager = SettingsManager.inMemory();
			const resourceLoader = new DefaultResourceLoader({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				settingsManager,
				extensionFactories: [sessionBannerExtension],
			});
			await resourceLoader.reload();

			// 1. text 模式：只输出最终助手回复文本。
			const { session: textSession } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: createScriptedStream([
					makeAssistantMessage([{ type: "text", text: "text 模式回复完成。" }]),
				]).streamFn,
				settingsManager,
				resourceLoader,
			});
			const textOut = new PassThrough();
			const readTextOut = collectStream(textOut);
			try {
				await runPrintMode(textSession, {
					mode: "text",
					prompt: "你好",
					output: textOut,
				});
				expect(textSession.extensionRunner.createContext().hasUI).toBe(false);
				expect(readTextOut().trim()).toBe("text 模式回复完成。");
			} finally {
				textSession.dispose();
			}

			// 2. json 模式：逐行输出完整 AgentEvent NDJSON。
			const { session: jsonSession } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: createScriptedStream([
					makeAssistantMessage([{ type: "text", text: "json 事件流完成。" }]),
				]).streamFn,
				settingsManager,
				resourceLoader,
			});
			const jsonOut = new PassThrough();
			const readJsonOut = collectStream(jsonOut);
			try {
				await runPrintMode(jsonSession, {
					mode: "json",
					prompt: "输出事件流",
					output: jsonOut,
				});
				const events = readJsonOut()
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line) as { type: string });
				expect(events.some((e) => e.type === "agent_start")).toBe(true);
				expect(events.some((e) => e.type === "message_end")).toBe(true);
				expect(events.some((e) => e.type === "agent_end")).toBe(true);
			} finally {
				jsonSession.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("runRpcMode() 通过内存 NDJSON 流处理 get_state / prompt / compact，并推送 extension_ui_request", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const settingsManager = SettingsManager.inMemory({
				compaction: {
					enabled: true,
					reserveTokens: 1,
					keepRecentTokens: 1,
				},
			});
			const resourceLoader = new DefaultResourceLoader({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				settingsManager,
				extensionFactories: [safetyGuardExtension, sessionBannerExtension],
			});
			await resourceLoader.reload();

			const { session } = await createAgentSession({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				model: createTestModel(),
				streamFn: createScriptedStream([
					makeAssistantMessage([{ type: "text", text: "RPC 第 1 轮完成。" }]),
				]).streamFn,
				settingsManager,
				resourceLoader,
			});

			const input = new PassThrough();
			const output = new PassThrough();
			const frames: Array<Record<string, unknown>> = [];
			const rl = createInterface({ input: output, terminal: false });
			rl.on("line", (line) => {
				if (line.trim()) {
					frames.push(JSON.parse(line) as Record<string, unknown>);
				}
			});

			const waitForFrame = async (
				predicate: (f: Record<string, unknown>) => boolean,
			): Promise<Record<string, unknown>> => {
				const deadline = Date.now() + 3000;
				while (Date.now() < deadline) {
					const hit = frames.find(predicate);
					if (hit) return hit;
					await new Promise((r) => setTimeout(r, 10));
				}
				throw new Error("等待 RPC 帧超时");
			};

			const rpcDone = runRpcMode(session, { input, output });
			try {
				// 1. 启动后 session_start 自动推送 extension_ui_request（setStatus + notify）。
				await waitForFrame(
					(f) => f.type === "extension_ui_request" && f.method === "setStatus",
				);
				await waitForFrame(
					(f) => f.type === "extension_ui_request" && f.method === "notify",
				);

				// 2. 发送 get_state 命令。
				input.write(`${JSON.stringify({ id: "req-1", type: "get_state" })}\n`);
				const stateRes = await waitForFrame(
					(f) => f.type === "response" && f.id === "req-1",
				);
				expect(stateRes.success).toBe(true);
				expect(
					(stateRes.data as { activeTools: string[] }).activeTools,
				).toContain("project_stats");

				// 3. 发送 prompt 命令，先收到 response 再收到 agent_end 事件。
				input.write(
					`${JSON.stringify({ id: "req-2", type: "prompt", message: "你好 RPC" })}\n`,
				);
				const promptRes = await waitForFrame(
					(f) => f.type === "response" && f.id === "req-2",
				);
				expect(promptRes.success).toBe(true);
				await waitForFrame((f) => f.type === "agent_end");

				// 4. 发送非法 JSON，服务端返回 success: false 而不崩溃。
				input.write("{bad json\n");
				const errRes = await waitForFrame(
					(f) => f.type === "response" && f.command === "parse",
				);
				expect(errRes.success).toBe(false);
			} finally {
				input.end();
				await rpcDone;
				rl.close();
				session.dispose();
			}
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("真实子进程握手：启动 cli.ts --mode rpc --offline --no-session 并完成 get_state 与 extension_ui_request 交互", async () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const child = spawn(
				process.execPath,
				[
					cliEntryPath,
					"--mode",
					"rpc",
					"--offline",
					"--no-session",
					"--cwd",
					workspace.cwd,
					"--agent-dir",
					workspace.agentDir,
					"--extension",
					join(currentDir, "../extensions/safety-guard.ts"),
					"--extension",
					join(currentDir, "../extensions/session-banner.ts"),
				],
				{ stdio: ["pipe", "pipe", "pipe"] },
			);

			const frames: Array<Record<string, unknown>> = [];
			const rl = createInterface({ input: child.stdout, terminal: false });
			rl.on("line", (line) => {
				if (line.trim()) {
					frames.push(JSON.parse(line) as Record<string, unknown>);
				}
			});

			const waitForFrame = async (
				predicate: (f: Record<string, unknown>) => boolean,
			): Promise<Record<string, unknown>> => {
				const deadline = Date.now() + 5000;
				while (Date.now() < deadline) {
					const hit = frames.find(predicate);
					if (hit) return hit;
					await new Promise((r) => setTimeout(r, 15));
				}
				throw new Error("等待子进程 RPC 帧超时");
			};

			try {
				const statusFrame = await waitForFrame(
					(f) => f.type === "extension_ui_request" && f.method === "setStatus",
				);
				expect(statusFrame.statusKey).toBe("nano-pi");

				child.stdin.write(
					`${JSON.stringify({ id: "sub-1", type: "get_state" })}\n`,
				);
				const stateRes = await waitForFrame(
					(f) => f.type === "response" && f.id === "sub-1",
				);
				expect(stateRes.success).toBe(true);
				expect(
					(stateRes.data as { activeTools: string[] }).activeTools,
				).toContain("project_stats");
			} finally {
				child.stdin.end();
				rl.close();
				await new Promise<void>((resolveExit) => {
					child.once("exit", () => resolveExit());
					setTimeout(() => {
						child.kill();
						resolveExit();
					}, 1000);
				});
			}
		} finally {
			workspace.cleanup();
		}
	});
});
