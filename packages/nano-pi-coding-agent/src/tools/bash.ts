import { spawn } from "node:child_process";
import type { AgentTool } from "nano-pi-agent-core";
import { int, obj, opt, str } from "nano-pi-schema";
import { truncateTail } from "./truncate.ts";

const bashParams = obj({
	command: str({ description: "要在工作目录下执行的 Shell 命令" }),
	timeout: opt(int({ description: "可选超时时间（秒）", minimum: 1 })),
});

/**
 * 创建内置 `bash` 工具：在 `cwd` 下执行 Shell 命令，支持超时与 `AbortSignal` 取消，
 * 并将合并后的 stdout/stderr 做尾部截断后返回。
 */
export function createBashTool(cwd: string): AgentTool<typeof bashParams> {
	return {
		name: "bash",
		label: "Bash",
		description: "在项目工作目录下执行 Shell 命令（如运行测试、查看目录等）。",
		parameters: bashParams,
		async execute(_toolCallId, params, signal) {
			return new Promise((resolvePromise, rejectPromise) => {
				if (signal?.aborted) {
					rejectPromise(new Error("命令执行已被取消"));
					return;
				}

				const child = spawn("sh", ["-c", params.command], {
					cwd,
					stdio: ["ignore", "pipe", "pipe"],
				});

				const chunks: Buffer[] = [];
				let timedOut = false;
				let aborted = false;

				child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
				child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));

				const onAbort = () => {
					aborted = true;
					child.kill("SIGTERM");
				};
				signal?.addEventListener("abort", onAbort, { once: true });

				const timer =
					params.timeout !== undefined
						? setTimeout(() => {
								timedOut = true;
								child.kill("SIGTERM");
							}, params.timeout * 1000)
						: undefined;

				const cleanup = () => {
					if (timer) clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				};

				child.on("error", (error) => {
					cleanup();
					rejectPromise(error);
				});

				child.on("close", (code) => {
					cleanup();
					const rawOutput = Buffer.concat(chunks).toString("utf8").trimEnd();
					const truncated = truncateTail(rawOutput);
					let text = truncated.content || "(无输出)";
					if (truncated.truncated) {
						text = `[已截断前部输出，仅保留末尾 ${truncated.outputLines}/${truncated.totalLines} 行]\n${text}`;
					}

					if (aborted) {
						rejectPromise(new Error(`命令已被中止\n${text}`));
						return;
					}
					if (timedOut) {
						rejectPromise(new Error(`命令执行超时（${params.timeout}s）\n${text}`));
						return;
					}
					if (code !== 0) {
						rejectPromise(new Error(`${text}\n\n命令退出码非零：${String(code)}`));
						return;
					}

					resolvePromise({
						content: [{ type: "text", text }],
						details: { exitCode: code, truncated: truncated.truncated },
					});
				});
			});
		},
	};
}
