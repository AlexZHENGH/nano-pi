import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatSessionTree } from "../persistence/session-store.ts";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { createBuggyMathWorkspace } from "../shared/fixture.ts";
import { createProviderRuntime } from "../shared/runtime.ts";
import {
	type LlmRequestSnapshot,
	type LlmResponseSnapshot,
	runCompactionWorkflow,
} from "./compact-session.ts";

/** 将阶段标签映射为英文目录 slug，便于按请求顺序落盘并对比。 */
function stageToSlug(stage: string): string {
	if (stage.includes("compact")) {
		return "compact";
	}
	if (stage.includes("追问")) {
		return "follow-up";
	}
	const turnMatch = stage.match(/第\s*(\d+)\s*轮/);
	if (turnMatch) {
		return `turn-${turnMatch[1]}`;
	}
	return "request";
}

/** 截断多行文本为单行预览，避免终端被长提示词刷屏。 */
function previewOneLine(text: string, maxChars = 64): string {
	const compact = text.replace(/\s+/g, " ").trim();
	if (!compact) {
		return "(空)";
	}
	return compact.length > maxChars ? `${compact.slice(0, maxChars)}…` : compact;
}

/**
 * 创建请求与响应记录器：
 * - 终端只打印紧凑概览（首行截断 + 字符数 + 工具数 + 消息数）；
 * - 每次调用落盘为独立目录 `req-01-turn-1/`，内含平级的 `request/` 与 `response/` 两个子目录。
 */
function createLlmExchangeRecorder(outputDir: string) {
	rmSync(outputDir, { recursive: true, force: true });
	mkdirSync(outputDir, { recursive: true });
	const exchangeDirs = new Map<number, string>();

	const onLlmRequest = (snapshot: LlmRequestSnapshot): void => {
		const seq = String(snapshot.index).padStart(2, "0");
		const dirName = `req-${seq}-${stageToSlug(snapshot.stage)}`;
		const exchangeDir = join(outputDir, dirName);
		const requestDir = join(exchangeDir, "request");
		mkdirSync(requestDir, { recursive: true });
		exchangeDirs.set(snapshot.index, exchangeDir);

		// 结构化配置与完整工具定义写入 request/meta.json，方便折叠查阅。
		writeFileSync(
			join(requestDir, "meta.json"),
			`${JSON.stringify(
				{
					index: snapshot.index,
					stage: snapshot.stage,
					model: snapshot.model,
					messageCount: snapshot.messages.length,
					tools: snapshot.tools,
				},
				null,
				2,
			)}\n`,
			"utf8",
		);

		// 系统提示词与每条消息各自独立写入纯原文 .md，便于编辑器直接对比 diff。
		writeFileSync(
			join(requestDir, "system.md"),
			snapshot.systemPrompt || "(空)",
			"utf8",
		);
		for (const [index, message] of snapshot.messages.entries()) {
			const msgSeq = String(index + 1).padStart(2, "0");
			writeFileSync(
				join(requestDir, `msg-${msgSeq}-${message.role}.md`),
				message.text || "(空)",
				"utf8",
			);
		}

		const systemFirstLine = previewOneLine(
			snapshot.systemPrompt.split("\n")[0] ?? "",
		);
		const toolNames = snapshot.tools.map((tool) => tool.name);
		const toolsSummary =
			toolNames.length > 0
				? `${toolNames.length} 个 (${toolNames.join(", ")})`
				: "0 个 (无)";
		const lastMsg = snapshot.messages.at(-1);
		const lastMsgPreview = lastMsg
			? `[${lastMsg.role}] ${previewOneLine(lastMsg.text)}`
			: "(无)";

		console.log(`[LLM 请求 #${snapshot.index} · ${snapshot.stage}]`);
		console.log(
			`  System: ${systemFirstLine} (共 ${snapshot.systemPrompt.length} 字符)`,
		);
		console.log(`  Tools : ${toolsSummary}`);
		console.log(
			`  Msgs  : ${snapshot.messages.length} 条 | 末条 ${lastMsgPreview}`,
		);
		console.log(`  详情  : output/compaction/${dirName}/\n`);
	};

	const onLlmResponse = (snapshot: LlmResponseSnapshot): void => {
		const exchangeDir = exchangeDirs.get(snapshot.index);
		if (!exchangeDir) {
			return;
		}
		const responseDir = join(exchangeDir, "response");
		mkdirSync(responseDir, { recursive: true });

		// 响应侧元数据（停止原因、token 用量与可选错误）写入 response/meta.json。
		writeFileSync(
			join(responseDir, "meta.json"),
			`${JSON.stringify(
				{
					stopReason: snapshot.stopReason,
					usage: snapshot.usage,
					...(snapshot.errorMessage
						? { errorMessage: snapshot.errorMessage }
						: {}),
				},
				null,
				2,
			)}\n`,
			"utf8",
		);

		// 按内容块原始顺序与 block.type 拆分文件：thinking/text 写 .md，toolCall 写 .json。
		for (const [index, block] of snapshot.content.entries()) {
			const blockSeq = String(index + 1).padStart(2, "0");
			if (block.type === "thinking") {
				writeFileSync(
					join(responseDir, `${blockSeq}-thinking.md`),
					block.thinking || "(空)",
					"utf8",
				);
			} else if (block.type === "text") {
				writeFileSync(
					join(responseDir, `${blockSeq}-text.md`),
					block.text || "(空)",
					"utf8",
				);
			} else if (block.type === "toolCall") {
				writeFileSync(
					join(responseDir, `${blockSeq}-toolCall-${block.name}.json`),
					`${JSON.stringify(
						{
							id: block.id,
							name: block.name,
							arguments: block.arguments,
						},
						null,
						2,
					)}\n`,
					"utf8",
				);
			}
		}
	};

	return { onLlmRequest, onLlmResponse };
}

async function main() {
	const { provider, model } = readCompatibleModel(process.env);
	const modelRuntime = await createProviderRuntime(provider);
	const workspace = createBuggyMathWorkspace();
	const sessionDir = join(workspace.rootDir, "sessions");
	const outputDir = fileURLToPath(
		new URL("../output/compaction", import.meta.url),
	);
	const recorder = createLlmExchangeRecorder(outputDir);

	try {
		console.log("正在运行 3 轮对话并触发 session.compact()...\n");
		const outcome = await runCompactionWorkflow({
			cwd: workspace.cwd,
			agentDir: workspace.agentDir,
			sessionDir,
			modelRuntime,
			model,
			initialPrompts: [
				"第 1 轮：请用一句话记住项目代号 ORION-7。",
				"第 2 轮：请用一句话记住服务监听端口 8080，数据库用 SQLite。",
				"第 3 轮：请用一句话确认以上信息都已收到。",
			],
			customInstructions:
				"请用中文简洁总结，务必保留项目代号、端口与数据库选型。",
			followUpPrompt:
				"请根据当前上下文回答：项目代号、端口和数据库分别是什么？",
			keepRecentTokens: 60,
			onLlmRequest: recorder.onLlmRequest,
			onLlmResponse: recorder.onLlmResponse,
		});

		console.log(
			`活跃消息数变化：${outcome.messagesBeforeCompact} 条 → 压缩后 ${outcome.messagesAfterCompact} 条`,
		);
		console.log(
			`切点 firstKeptEntryId：${outcome.compaction.firstKeptEntryId}`,
		);
		console.log(`\n--- 生成的压缩摘要 ---\n${outcome.compaction.summary}\n`);
		console.log(`--- 压缩后追问回复 ---\n${outcome.followUpReply}\n`);
		console.log(
			"--- 磁盘 JSONL 条目（注意原始历史仍在，末尾追加了 compaction）---",
		);
		console.log(formatSessionTree(outcome.sessionFile));
		console.log(
			`\n完整请求与响应目录已写入：${outputDir}（已由 output/.gitignore 忽略）`,
		);
	} finally {
		workspace.cleanup();
	}
}

await main();
