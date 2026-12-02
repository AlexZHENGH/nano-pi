import { readFileSync } from "node:fs";
import type { Api, Model } from "@earendil-works/pi-ai";
import { contentText } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	type ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

/** 持久化会话单轮执行后的结构化摘要。 */
export type SessionTurnResult = {
	/** 落盘的 JSONL 会话文件绝对路径。 */
	sessionFile: string;
	/** 本轮结束后会话树的当前叶节点 `id`（可作为后续 `branchFromId`）。 */
	leafId: string;
	/** JSONL 中当前累计的条目数量（不含首行 `session` 头）。 */
	entryCount: number;
	/** 本轮助手最终文本回复。 */
	reply: string;
};

/** 创建全新持久化会话的参数。 */
export type StartSessionOptions = {
	cwd: string;
	agentDir: string;
	/** 存放 JSONL 会话文件的目录。 */
	sessionDir: string;
	modelRuntime: ModelRuntime;
	model: Model<Api>;
	prompt: string;
};

/** 恢复或从历史节点分叉持久化会话的参数。 */
export type ResumeSessionOptions = {
	cwd: string;
	agentDir: string;
	/** 已存在的 JSONL 会话文件路径。 */
	sessionFile: string;
	modelRuntime: ModelRuntime;
	model: Model<Api>;
	prompt: string;
	/** 可选：指定从某个历史条目 `id` 分叉出新分支；省略时沿原叶节点续聊。 */
	branchFromId?: string;
};

/** 辅助函数：把落盘后的 JSONL 文件渲染为直观的 `id / parentId` 树形摘要，便于 CLI 观察。 */
export function formatSessionTree(sessionFile: string): string {
	const rawLines = readFileSync(sessionFile, "utf8")
		.split("\n")
		.filter((line) => line.trim().length > 0);

	return rawLines
		.map((line, index) => {
			const record = JSON.parse(line) as Record<string, unknown>;
			if (record.type === "session") {
				return `L${index + 1} [session] id=${record.id} version=${record.version}`;
			}
			const id = String(record.id ?? "");
			const parentId =
				record.parentId === null ? "root" : String(record.parentId);
			if (record.type === "message") {
				const msg = record.message as { role?: string; content?: unknown };
				const preview =
					typeof msg.content === "string"
						? msg.content
						: Array.isArray(msg.content)
							? contentText(msg.content as never)
							: "";
				const short = preview.replace(/\s+/g, " ").slice(0, 48);
				return `L${index + 1} [message:${msg.role}] id=${id} parent=${parentId} "${short}"`;
			}
			return `L${index + 1} [${record.type}] id=${id} parent=${parentId}`;
		})
		.join("\n");
}

/** 内部复用逻辑：给定已就绪的 `SessionManager`，创建会话、执行一轮对话并释放资源。 */
async function runSingleTurn(
	sessionManager: SessionManager,
	options: {
		cwd: string;
		agentDir: string;
		modelRuntime: ModelRuntime;
		model: Model<Api>;
		prompt: string;
	},
): Promise<SessionTurnResult> {
	const settingsManager = SettingsManager.create(options.cwd, options.agentDir);
	const resourceLoader = new DefaultResourceLoader({
		cwd: options.cwd,
		agentDir: options.agentDir,
		settingsManager,
	});
	await resourceLoader.reload();

	const { session } = await createAgentSession({
		cwd: options.cwd,
		agentDir: options.agentDir,
		modelRuntime: options.modelRuntime,
		model: options.model,
		settingsManager,
		resourceLoader,
		sessionManager,
	});

	let reply = "";
	const unsubscribe = session.subscribe((event) => {
		if (event.type === "message_end" && event.message.role === "assistant") {
			const text = contentText(event.message.content).trim();
			if (text) reply = text;
		}
	});

	try {
		await session.prompt(options.prompt);
		const sessionFile = sessionManager.getSessionFile();
		const leafId = sessionManager.getLeafId();
		if (!sessionFile || !leafId) {
			throw new Error("持久化会话未生成有效的 sessionFile 或 leafId");
		}
		return {
			sessionFile,
			leafId,
			entryCount: sessionManager.getEntryCount(),
			reply,
		};
	} finally {
		unsubscribe();
		session.dispose();
	}
}

/**
 * 创建一个落盘到 `sessionDir` 的持久化编程会话并执行首轮对话，
 * 返回生成的 JSONL 文件路径、当前叶节点 `leafId` 与回复内容。
 */
export async function startPersistentSession(
	options: StartSessionOptions,
): Promise<SessionTurnResult> {
	// 1. 使用 SessionManager.create(options.cwd, options.sessionDir) 创建落盘会话管理器，
	//    初始化 SettingsManager.create(options.cwd, options.agentDir) 与 DefaultResourceLoader（记得 reload()），
	//    调用 createAgentSession({ ..., sessionManager }) 创建会话并执行 await session.prompt(options.prompt)。
	// 2. 从 session.subscribe() 收集本轮助手最终文本 reply，在 finally 中清理订阅并 session.dispose()；
	//    返回 { sessionFile: sessionManager.getSessionFile()!, leafId: sessionManager.getLeafId()!,
	//    entryCount: sessionManager.getEntryCount(), reply }。
	const sessionManager = SessionManager.create(options.cwd, options.sessionDir);
	return runSingleTurn(sessionManager, options);
}

/**
 * 重新打开已落盘的 JSONL 会话文件：
 * - 未传 `branchFromId` 时沿当前叶节点恢复上下文继续对话；
 * - 传入 `branchFromId` 时先调用 `sessionManager.branch(branchFromId)` 将叶指针切回该历史节点，
 *   再在同一份 JSONL 文件中追加一条全新的分支路径（不删除旧分支）。
 */
export async function resumePersistentSession(
	options: ResumeSessionOptions,
): Promise<SessionTurnResult> {
	// 1. 调用 SessionManager.open(options.sessionFile) 从磁盘加载已有会话树；
	const sessionManager = SessionManager.open(options.sessionFile);
	// 2. 若传入了 options.branchFromId，在创建 AgentSession 之前调用 sessionManager.branch(options.branchFromId)；
	if (options.branchFromId) {
		sessionManager.branch(options.branchFromId);
	}
	// 3. 初始化 SettingsManager / DefaultResourceLoader 与 createAgentSession({ ..., sessionManager })，
	//    订阅助手最终文本并运行 await session.prompt(options.prompt)，在 finally 中释放资源并返回 SessionTurnResult。
	return runSingleTurn(sessionManager, options);
}
