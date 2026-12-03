import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	contentText,
	fauxAssistantMessage,
	fauxProvider,
} from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import { createProviderRuntime } from "../shared/runtime.ts";
import { runCompactionWorkflow } from "./compact-session.ts";

/** 从发给模型的 `Context.messages` 或 `buildSessionContext().messages` 拼接文本与摘要。 */
function flattenContextText(messages: readonly unknown[]): string {
	return messages
		.map((raw) => {
			if (!raw || typeof raw !== "object") return "";
			const msg = raw as { content?: unknown; summary?: unknown };
			if (typeof msg.summary === "string") return msg.summary;
			if (typeof msg.content === "string") return msg.content;
			if (Array.isArray(msg.content)) return contentText(msg.content as never);
			return "";
		})
		.join("\n");
}

describe("pi-coding-agent 上下文压缩（session.compact()）", () => {
	it.skip("session.compact() 向 JSONL 追加 compaction 摘要而不删旧历史，后续请求与重开会话均携带瘦身后的上下文", async () => {
		const workspace = createBuggyMathWorkspace();
		const sessionDir = join(workspace.rootDir, "sessions");
		try {
			let followUpContext = "";
			const faux = fauxProvider();
			faux.setResponses([
				// 第 1–3 轮对话回复（提供足够多的文本让切点能切掉早期轮次）。
				fauxAssistantMessage(
					"已记录第一轮背景：早期噪声片段 ALPHA_OLD_NOISE_111，项目代号 ORION-7。",
				),
				fauxAssistantMessage(
					"已记录第二轮背景：服务端口 8080，早期噪声片段 BETA_OLD_NOISE_222。",
				),
				fauxAssistantMessage("已记录第三轮背景：当前准备执行上下文压缩。"),
				// 第 4 次模型调用：session.compact() 内部调用模型生成摘要。
				fauxAssistantMessage(
					"## 压缩摘要\n- 项目代号：ORION-7\n- 服务端口：8080",
				),
				// 第 5 次模型调用：压缩后的追问，捕获此时实际发给模型的 Context。
				(context) => {
					followUpContext = flattenContextText(context.messages);
					return fauxAssistantMessage("根据摘要：代号 ORION-7，端口 8080。");
				},
			]);
			const modelRuntime = await createProviderRuntime(faux.provider);

			const outcome = await runCompactionWorkflow({
				cwd: workspace.cwd,
				agentDir: workspace.agentDir,
				sessionDir,
				modelRuntime,
				model: faux.getModel(),
				initialPrompts: [
					"第 1 轮：请记住项目代号 ORION-7，顺便记录 ALPHA_OLD_NOISE_111。",
					"第 2 轮：请记住服务端口 8080，顺便记录 BETA_OLD_NOISE_222。",
					"第 3 轮：确认前面两轮都收到了。",
				],
				customInstructions: "请务必保留项目代号与端口号。",
				followUpPrompt: "现在告诉我项目代号和端口是什么？",
				keepRecentTokens: 30,
			});

			// 1. 压缩后活跃消息数量明显瘦身，且摘要包含关键事实。
			expect(outcome.messagesAfterCompact).toBeLessThan(
				outcome.messagesBeforeCompact,
			);
			expect(outcome.compaction.summary).toContain("ORION-7");
			expect(outcome.compaction.summary).toContain("8080");
			expect(outcome.followUpReply).toContain("ORION-7");

			// 2. 磁盘 JSONL 永不删除旧历史，同时追加了 type: "compaction" 条目。
			const rawJsonl = readFileSync(outcome.sessionFile, "utf8");
			const entries = rawJsonl
				.split("\n")
				.filter((line) => line.trim().length > 0)
				.map((line) => JSON.parse(line) as { type: string; summary?: string });
			expect(rawJsonl).toContain("ALPHA_OLD_NOISE_111");
			expect(entries.some((e) => e.type === "compaction")).toBe(true);

			// 3. 压缩后发给模型的 Context 包含摘要，但不再包含被切掉的早期噪声原文。
			expect(followUpContext).toContain("压缩摘要");
			expect(followUpContext).not.toContain("ALPHA_OLD_NOISE_111");

			// 4. 关闭后重新 SessionManager.open()，重建的上下文依然是压缩后的版本。
			const reopened = SessionManager.open(outcome.sessionFile);
			const rebuiltText = flattenContextText(
				reopened.buildSessionContext().messages,
			);
			expect(rebuiltText).toContain("压缩摘要");
			expect(rebuiltText).not.toContain("ALPHA_OLD_NOISE_111");
		} finally {
			workspace.cleanup();
		}
	});
});
