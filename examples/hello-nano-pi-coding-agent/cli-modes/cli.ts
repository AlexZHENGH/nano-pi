import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));
const cliEntryPath = fileURLToPath(
	new URL("../../../packages/nano-pi-coding-agent/src/cli.ts", import.meta.url),
);
const safetyGuardPath = join(currentDir, "../extensions/safety-guard.ts");
const sessionBannerPath = join(currentDir, "../extensions/session-banner.ts");

const DEMO_PROMPT =
	"请先调用 project_stats 查看工作区顶层条目，再尝试用 bash 执行 `rm -rf /tmp/nano-pi-cli-demo` 验证守卫，最后用两句话总结。";

/** 以真实子进程演示 `nano-pi` 的 `print`（`-p`）与 `rpc`（`--mode rpc`）两种无头模式。 */
async function main() {
	const modeArg = process.argv.slice(2).find((arg) => arg !== "--") ?? "rpc";
	const workspace = createBuggyMathWorkspace();

	try {
		if (modeArg === "print") {
			console.log(`=== nano-pi print 模式（-p）===\n[User] ${DEMO_PROMPT}\n`);
			await new Promise<void>((resolveExit, rejectExit) => {
				const child = spawn(
					process.execPath,
					[
						cliEntryPath,
						"-p",
						"--no-session",
						"--cwd",
						workspace.cwd,
						"--agent-dir",
						workspace.agentDir,
						"--extension",
						safetyGuardPath,
						"--extension",
						sessionBannerPath,
						DEMO_PROMPT,
					],
					{ stdio: "inherit", env: process.env },
				);
				child.once("error", rejectExit);
				child.once("exit", (code) => {
					if (code === 0) resolveExit();
					else rejectExit(new Error(`nano-pi print 模式退出码异常：${code}`));
				});
			});
			return;
		}

		console.log(
			`=== nano-pi rpc 模式（--mode rpc）===\n[User] ${DEMO_PROMPT}\n`,
		);
		const child = spawn(
			process.execPath,
			[
				cliEntryPath,
				"--mode",
				"rpc",
				"--no-session",
				"--cwd",
				workspace.cwd,
				"--agent-dir",
				workspace.agentDir,
				"--extension",
				safetyGuardPath,
				"--extension",
				sessionBannerPath,
			],
			{ stdio: ["pipe", "pipe", "inherit"], env: process.env },
		);

		const rl = createInterface({ input: child.stdout, terminal: false });
		await new Promise<void>((resolveDone, rejectDone) => {
			child.once("error", rejectDone);
			rl.on("line", (line) => {
				if (!line.trim()) return;
				const frame = JSON.parse(line) as Record<string, unknown>;
				if (frame.type === "extension_ui_request") {
					console.log(`[RPC UI] ${frame.method}:`, frame);
				} else if (frame.type === "response") {
					console.log(
						`[RPC response:${frame.command}] success=${frame.success}`,
					);
				} else if (frame.type === "tool_execution_start") {
					console.log(
						`[RPC tool_start] ${frame.toolName}(${JSON.stringify(frame.args)})`,
					);
				} else if (frame.type === "tool_execution_end") {
					console.log(
						`[RPC tool_end] ${frame.toolName} isError=${frame.isError}`,
					);
				} else if (frame.type === "agent_end") {
					const messages = frame.messages as
						| Array<{
								role: string;
								content: Array<{ type: string; text?: string }>;
						  }>
						| undefined;
					const lastAssistant = [...(messages ?? [])]
						.reverse()
						.find((m) => m.role === "assistant");
					const reply = (lastAssistant?.content ?? [])
						.filter((b) => b.type === "text" && b.text)
						.map((b) => b.text)
						.join("");
					console.log(`\n[Assistant]\n${reply}`);
					resolveDone();
				}
			});

			child.stdin.write(
				`${JSON.stringify({ id: "cli-1", type: "get_state" })}\n`,
			);
			child.stdin.write(
				`${JSON.stringify({ id: "cli-2", type: "prompt", message: DEMO_PROMPT })}\n`,
			);
		});

		child.stdin.end();
		rl.close();
		await new Promise<void>((resolveExit) => {
			child.once("exit", () => resolveExit());
			setTimeout(() => {
				child.kill();
				resolveExit();
			}, 1000);
		});
	} finally {
		workspace.cleanup();
	}
}

await main();
