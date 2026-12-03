import { readFileSync } from "node:fs";
import type { RpcExtensionUIRequest } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import {
	buildPiArgs,
	PiRpcClient,
	prepareIsolatedAgentDir,
	resolveSafetyGuardExtensionPath,
	resolveSessionBannerExtensionPath,
} from "./pi-cli.ts";

describe("pi-coding-agent CLI 三种运行模式（print / rpc / interactive）", () => {
	it.skip("prepareIsolatedAgentDir 生成合法 models.json，buildPiArgs 正确组装三种模式参数", () => {
		const workspace = createBuggyMathWorkspace();
		try {
			const modelsPath = prepareIsolatedAgentDir(workspace.agentDir, {
				provider: "my-provider",
				baseUrl: "http://127.0.0.1:11434/v1",
				apiKey: "offline-test-key",
				modelId: "demo-coder",
			});

			const modelsJson = JSON.parse(readFileSync(modelsPath, "utf8")) as {
				providers: Record<
					string,
					{ baseUrl: string; api: string; models: Array<{ id: string }> }
				>;
			};
			expect(modelsJson.providers["my-provider"]?.api).toBe(
				"openai-completions",
			);
			expect(modelsJson.providers["my-provider"]?.models[0]?.id).toBe(
				"demo-coder",
			);

			const guardPath = resolveSafetyGuardExtensionPath();
			const printArgs = buildPiArgs({
				mode: "print",
				agentDir: workspace.agentDir,
				model: "my-provider/demo-coder",
				extensionPaths: [guardPath],
				prompt: "只回复 OK",
				noSession: true,
			});
			expect(printArgs).toContain("--agent-dir");
			expect(printArgs).toContain("--no-extensions");
			expect(printArgs).toContain("--extension");
			expect(printArgs).toContain(guardPath);
			expect(printArgs).toContain("-p");
			expect(printArgs).toContain("只回复 OK");

			const rpcArgs = buildPiArgs({
				mode: "rpc",
				agentDir: workspace.agentDir,
				model: "my-provider/demo-coder",
				extensionPaths: [guardPath],
				noSession: true,
			});
			expect(rpcArgs).toContain("--mode");
			expect(rpcArgs).toContain("rpc");

			const interactiveArgs = buildPiArgs({
				mode: "interactive",
				agentDir: workspace.agentDir,
				model: "my-provider/demo-coder",
			});
			expect(interactiveArgs).not.toContain("-p");
			expect(interactiveArgs).not.toContain("--mode");
		} finally {
			workspace.cleanup();
		}
	});

	it.skip("真实拉起本地 pi --mode rpc 子进程，完成 NDJSON get_state 握手并验证扩展与模型配置", async () => {
		const workspace = createBuggyMathWorkspace();
		prepareIsolatedAgentDir(workspace.agentDir, {
			provider: "my-provider",
			baseUrl: "http://127.0.0.1:11434/v1",
			apiKey: "offline-test-key",
			modelId: "demo-coder",
		});

		const args = buildPiArgs({
			mode: "rpc",
			agentDir: workspace.agentDir,
			model: "my-provider/demo-coder",
			extensionPaths: [
				resolveSafetyGuardExtensionPath(),
				resolveSessionBannerExtensionPath(),
			],
			offline: true,
			noSession: true,
		});

		const uiRequests: RpcExtensionUIRequest[] = [];
		const client = new PiRpcClient({
			cwd: workspace.cwd,
			args,
			onEvent: (event) => {
				if (event.type === "extension_ui_request") {
					uiRequests.push(event);
				}
			},
		});
		try {
			const response = await client.request({ type: "get_state" }, 20_000);
			expect(response.type).toBe("response");
			expect(response.command).toBe("get_state");
			expect(response.success).toBe(true);

			if (response.success && response.command === "get_state") {
				expect(response.data.model?.provider).toBe("my-provider");
				expect(response.data.model?.id).toBe("demo-coder");
				expect(response.data.isStreaming).toBe(false);
			}

			// 挂载 session-banner 扩展后，RPC 启动阶段应推送 setStatus 与 notify 两条 UI 请求帧。
			const uiMethods = uiRequests.map((event) => event.method);
			expect(uiMethods).toContain("setStatus");
			expect(uiMethods).toContain("notify");
		} finally {
			await client.close();
			workspace.cleanup();
		}
	}, 25_000);
});
