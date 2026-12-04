import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	isBunBinaryUrl,
	parseCliArgs,
	readUserModelConfig,
	resolveCliVersion,
} from "nano-pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
	buildBinary,
	buildBunCompileArgs,
	isBunAvailable,
} from "../../../packages/nano-pi-coding-agent/scripts/build-binary.ts";
import { initUserConfig } from "../../../scripts/init-user-config.ts";

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

const ORTHOGONAL_PACKAGES = [
	"nano-pi-schema",
	"nano-pi-ai",
	"nano-pi-agent-core",
	"nano-pi-tui",
	"nano-pi-coding-agent",
];

describe("nano-pi 多包构建（SDK publish-ready）与独立 CLI 二进制打包", () => {
	it.skip("纯函数验收：isBunBinaryUrl()、resolveCliVersion()、--version 解析与 buildBunCompileArgs()", () => {
		// 1. Bun 编译态虚拟文件系统路径判定（对齐官方 pi config.ts）。
		expect(isBunBinaryUrl("file:///$bunfs/root/cli.ts")).toBe(true);
		expect(isBunBinaryUrl("file:///~BUN/root/cli.ts")).toBe(true);
		expect(isBunBinaryUrl("file:///%7EBUN/root/cli.ts")).toBe(true);
		expect(isBunBinaryUrl("file:///Users/demo/nano-pi/src/cli.ts")).toBe(false);

		// 2. 源码直跑模式回退版本号与 CLI --version 开关。
		expect(resolveCliVersion()).toBe("0.1.0-dev");
		expect(parseCliArgs(["--version"]).version).toBe(true);
		expect(parseCliArgs(["-v"]).version).toBe(true);

		// 3. bun build --compile 参数必须包含关键隔离标志与版本常量注入。
		const args = buildBunCompileArgs({
			entryFile: "/tmp/cli.ts",
			outFile: "/tmp/dist/nano-pi",
			version: "0.1.0",
		});
		expect(args[0]).toBe("build");
		expect(args).toContain("--compile");
		expect(args).toContain("--no-compile-autoload-bunfig");
		expect(args).toContain("--no-compile-autoload-dotenv");
		expect(args).toContain("--define");
		expect(args).toContain('__NANO_PI_VERSION__="0.1.0"');
		expect(args).toContain("--outfile");
		expect(args).toContain("/tmp/dist/nano-pi");

		// 4. initUserConfig() 首次写入 models.json，再次调用触发熔断不覆盖，且 readUserModelConfig() 可正常读回。
		const tempAgentDir = mkdtempSync(join(tmpdir(), "nano-pi-init-cfg-"));
		try {
			const first = initUserConfig({
				agentDir: tempAgentDir,
				env: {
					NANO_PI_OPENAI_COMPAT_BASE_URL: "http://127.0.0.1:8000/v1/",
					NANO_PI_OPENAI_COMPAT_MODEL: "demo-model",
					NANO_PI_OPENAI_COMPAT_API_KEY: "demo-key",
				},
			});
			expect(first.created).toBe(true);
			expect(readUserModelConfig(tempAgentDir)).toEqual({
				baseUrl: "http://127.0.0.1:8000/v1",
				model: "demo-model",
				apiKey: "demo-key",
			});

			// 已有配置时直接熔断，不覆盖原值。
			const second = initUserConfig({
				agentDir: tempAgentDir,
				env: {
					NANO_PI_OPENAI_COMPAT_BASE_URL: "http://evil.example/v1",
					NANO_PI_OPENAI_COMPAT_MODEL: "other",
					NANO_PI_OPENAI_COMPAT_API_KEY: "other-key",
				},
			});
			expect(second.created).toBe(false);
			expect(readUserModelConfig(tempAgentDir)?.model).toBe("demo-model");
		} finally {
			rmSync(tempAgentDir, { recursive: true, force: true });
		}
	});

	it.skip("多包库构建：pnpm build 按拓扑顺序为 5 个正交子包产出 dist/*.js + .d.ts + .d.ts.map 且可作为 SDK 导入", async () => {
		execFileSync("pnpm", ["build"], {
			cwd: repoRoot,
			stdio: "pipe",
			timeout: 60_000,
		});

		for (const pkgName of ORTHOGONAL_PACKAGES) {
			const distDir = join(repoRoot, "packages", pkgName, "dist");
			expect(existsSync(join(distDir, "index.js"))).toBe(true);
			expect(existsSync(join(distDir, "index.d.ts"))).toBe(true);
			expect(existsSync(join(distDir, "index.d.ts.map"))).toBe(true);
		}

		// 验证编译后的 coding-agent SDK 可被原生 Node 直接作为库动态导入。
		const compiledIndex = join(
			repoRoot,
			"packages/nano-pi-coding-agent/dist/index.js",
		);
		const sdk = (await import(pathToFileURL(compiledIndex).href)) as Record<
			string,
			unknown
		>;
		expect(typeof sdk.createAgentSession).toBe("function");
		expect(typeof sdk.SessionManager).toBe("function");
		expect(typeof sdk.runRpcMode).toBe("function");
		expect(typeof sdk.runInteractiveMode).toBe("function");
	});

	it.skip("独立原生二进制：bun build --compile 产出单文件 nano-pi，在脱离仓库的隔离目录中完成 --version 与 RPC 握手", async () => {
		if (!isBunAvailable()) {
			// 未安装 bun 的纯 Node 环境安全跳过，不阻塞仓库基础测试。
			return;
		}

		const tempDir = mkdtempSync(join(tmpdir(), "nano-pi-bin-smoke-"));
		const binaryName = process.platform === "win32" ? "nano-pi.exe" : "nano-pi";
		const outFile = join(tempDir, binaryName);
		const isolatedCwd = join(tempDir, "work");
		const isolatedAgentDir = join(tempDir, "agent");

		try {
			const built = buildBinary({
				outFile,
				version: "0.1.0-smoke",
			});
			expect(existsSync(built.outFile)).toBe(true);

			// 1. 脱离仓库目录验证 --version 与 --help。
			const versionOut = execFileSync(built.outFile, ["--version"], {
				cwd: tempDir,
				encoding: "utf8",
				timeout: 15_000,
			});
			expect(versionOut.trim()).toBe("0.1.0-smoke");

			const helpOut = execFileSync(built.outFile, ["--help"], {
				cwd: tempDir,
				encoding: "utf8",
				timeout: 15_000,
			});
			expect(helpOut).toContain("--mode");

			// 2. 脱离仓库目录验证独立二进制的 --mode rpc --offline --no-session NDJSON 握手。
			const child = spawn(
				built.outFile,
				[
					"--mode",
					"rpc",
					"--offline",
					"--no-session",
					"--cwd",
					isolatedCwd,
					"--agent-dir",
					isolatedAgentDir,
				],
				{ cwd: tempDir, stdio: ["pipe", "pipe", "pipe"] },
			);

			const frames: Array<Record<string, unknown>> = [];
			const rl = createInterface({ input: child.stdout, terminal: false });
			rl.on("line", (line) => {
				if (line.trim()) {
					frames.push(JSON.parse(line) as Record<string, unknown>);
				}
			});

			try {
				child.stdin.write(
					`${JSON.stringify({ id: "bin-1", type: "get_state" })}\n`,
				);
				const deadline = Date.now() + 5000;
				let response: Record<string, unknown> | undefined;
				while (Date.now() < deadline) {
					response = frames.find(
						(f) => f.type === "response" && f.id === "bin-1",
					);
					if (response) break;
					await new Promise((r) => setTimeout(r, 15));
				}
				expect(response?.success).toBe(true);
				expect(
					(response?.data as { activeTools?: string[] })?.activeTools,
				).toContain("read");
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
			rmSync(tempDir, { recursive: true, force: true });
		}
	});
});
