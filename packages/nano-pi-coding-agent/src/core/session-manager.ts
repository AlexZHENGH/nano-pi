import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { AgentMessage } from "nano-pi-agent-core";
import { COMPACTION_SUMMARY_PREFIX, COMPACTION_SUMMARY_SUFFIX } from "./compaction.ts";

/** 当前 JSONL 会话文件格式版本号，与官方 `pi-coding-agent` 保持一致。 */
export const CURRENT_SESSION_VERSION = 3;

/** JSONL 首行的会话头元数据。 */
export type SessionHeader = {
	type: "session";
	version: number;
	id: string;
	timestamp: string;
	cwd: string;
};

/** 树节点公共字段：每条条目都有唯一 `id` 与指向父节点的 `parentId`（首条为 `null`）。 */
export type SessionEntryBase = {
	type: string;
	id: string;
	parentId: string | null;
	timestamp: string;
};

/** 对话消息节点，记录一轮对话中产生的 `user`、`assistant` 或 `toolResult` 消息。 */
export type SessionMessageEntry = SessionEntryBase & {
	type: "message";
	message: AgentMessage;
};

/**
 * 上下文压缩摘要节点：记录压缩摘要、保留原文的起点 `firstKeptEntryId` 与压缩前估算 token 数。
 * 追加到 JSONL 末尾而不删除旧消息，重建上下文时由最新压缩节点接管历史前缀。
 */
export type CompactionEntry = SessionEntryBase & {
	type: "compaction";
	summary: string;
	firstKeptEntryId: string;
	tokensBefore: number;
};

/**
 * 会话树条目联合类型（包含对话消息节点与上下文压缩节点）。
 * 与官方 `pi-coding-agent` 的差异：省略了 `model_change`、`thinking_level_change`、`label` 与 `branch_summary` 等附加条目。
 */
export type SessionEntry = SessionMessageEntry | CompactionEntry;

/** JSONL 文件中的任意一行：首行为 `SessionHeader`，后续为 `SessionEntry`。 */
export type FileEntry = SessionHeader | SessionEntry;

/** `buildSessionContext()` 返回的活跃分支上下文。 */
export type SessionContext = {
	messages: AgentMessage[];
};

/** 生成 8 位短十六进制节点 ID，避免与已有节点冲突。 */
function generateEntryId(existing: ReadonlyMap<string, SessionEntry>): string {
	for (let i = 0; i < 100; i++) {
		const id = randomUUID().slice(0, 8);
		if (!existing.has(id)) {
			return id;
		}
	}
	return randomUUID();
}

/** 根据时间戳与会话 ID 生成安全、按时间有序的 JSONL 文件名。 */
function buildSessionFilename(timestamp: string, sessionId: string): string {
	const safeTimestamp = timestamp.replace(/[:.]/g, "-");
	return `${safeTimestamp}_${sessionId}.jsonl`;
}

/**
 * 追加式 JSONL 会话树管理器：
 * - 磁盘上以“首行 `session` 头 + 每行一条 `SessionEntry`”存储，只追加不改写旧行；
 * - 内存中维护 `byId` 索引与当前叶节点指针 `leafId`，支持通过 `branch(entryId)` 在同一份文件中分叉探索；
 * - 采用延迟 flush 策略：新建持久化会话时仅在内存中准备 header，直到出现真实对话消息（`user` 或 `assistant`）
 *   才创建文件并一次性写入 header 与已累计条目，避免空会话在磁盘留下垃圾文件。
 *
 * 与官方 `pi-coding-agent` 的差异：省略了旧版本格式迁移（v1/v2 → v3）、文件锁、
 * `session_info` / `label` / `model_change` 等附加条目类型与分支摘要节点。
 */
export class SessionManager {
	private readonly cwd: string;
	private readonly sessionFile: string | undefined;
	private readonly persist: boolean;
	private header: SessionHeader;
	private fileEntries: FileEntry[];
	private byId: Map<string, SessionEntry>;
	private leafId: string | null;
	private flushed: boolean;

	private constructor(params: {
		cwd: string;
		sessionFile: string | undefined;
		persist: boolean;
		header: SessionHeader;
		fileEntries: FileEntry[];
		byId: Map<string, SessionEntry>;
		leafId: string | null;
		flushed: boolean;
	}) {
		this.cwd = params.cwd;
		this.sessionFile = params.sessionFile;
		this.persist = params.persist;
		this.header = params.header;
		this.fileEntries = params.fileEntries;
		this.byId = params.byId;
		this.leafId = params.leafId;
		this.flushed = params.flushed;
	}

	/**
	 * 创建一个落盘到 `sessionDir` 的新持久化会话管理器。
	 * 注意：遵循延迟 flush 策略，调用此时不会立即在磁盘创建 `.jsonl` 文件，
	 * 直到追加第一条 `user` 或 `assistant` 消息时才会建目录并落盘。
	 */
	static create(cwd: string, sessionDir: string): SessionManager {
		const resolvedCwd = resolve(cwd);
		const resolvedDir = resolve(sessionDir);
		const id = randomUUID();
		const timestamp = new Date().toISOString();
		const header: SessionHeader = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id,
			timestamp,
			cwd: resolvedCwd,
		};
		const sessionFile = join(resolvedDir, buildSessionFilename(timestamp, id));
		return new SessionManager({
			cwd: resolvedCwd,
			sessionFile,
			persist: true,
			header,
			fileEntries: [header],
			byId: new Map(),
			leafId: null,
			flushed: false,
		});
	}

	/**
	 * 创建一个仅存在于内存中的会话管理器（不写磁盘，适合单元测试或临时脚本）。
	 */
	static inMemory(cwd = process.cwd()): SessionManager {
		const resolvedCwd = resolve(cwd);
		const header: SessionHeader = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: randomUUID(),
			timestamp: new Date().toISOString(),
			cwd: resolvedCwd,
		};
		return new SessionManager({
			cwd: resolvedCwd,
			sessionFile: undefined,
			persist: false,
			header,
			fileEntries: [header],
			byId: new Map(),
			leafId: null,
			flushed: false,
		});
	}

	/**
	 * 从磁盘打开已存在的 JSONL 会话文件，重建节点索引并定位到最后一条条目的 `leafId`。
	 */
	static open(sessionFile: string): SessionManager {
		// 1. 解析 sessionFile 绝对路径并确认文件存在（不存在时抛出清晰错误）；
		const resolvedFile = resolve(sessionFile);
		if (!existsSync(resolvedFile)) {
			throw new Error(`会话文件不存在：${resolvedFile}`);
		}

		// 2. 按行读取非空内容并 JSON.parse，校验首行必须为 type === "session" 的 SessionHeader；
		const rawLines = readFileSync(resolvedFile, "utf8")
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.length > 0);
		if (rawLines.length === 0) {
			throw new Error(`会话文件为空：${resolvedFile}`);
		}

		const firstRecord = JSON.parse(rawLines[0] ?? "") as Partial<FileEntry>;
		if (
			firstRecord.type !== "session" ||
			typeof firstRecord.id !== "string" ||
			typeof firstRecord.cwd !== "string"
		) {
			throw new Error(`会话文件首行不是有效的 session header：${resolvedFile}`);
		}
		const header = firstRecord as SessionHeader;

		// 3. 遍历后续行，逐条加入 fileEntries 与 byId 映射，并把 leafId 推进到最后一条条目的 id；
		const fileEntries: FileEntry[] = [header];
		const byId = new Map<string, SessionEntry>();
		let leafId: string | null = null;

		for (let i = 1; i < rawLines.length; i++) {
			const entry = JSON.parse(rawLines[i] ?? "") as SessionEntry;
			fileEntries.push(entry);
			byId.set(entry.id, entry);
			leafId = entry.id;
		}

		// 4. 返回已置 persist: true、flushed: true 的 SessionManager 实例。
		return new SessionManager({
			cwd: header.cwd,
			sessionFile: resolvedFile,
			persist: true,
			header,
			fileEntries,
			byId,
			leafId,
			flushed: true,
		});
	}

	/** 返回当前会话的工作目录。 */
	getCwd(): string {
		return this.cwd;
	}

	/** 返回会话头元数据。 */
	getHeader(): SessionHeader {
		return this.header;
	}

	/** 返回持久化 JSONL 文件路径；内存模式返回 `undefined`。 */
	getSessionFile(): string | undefined {
		return this.sessionFile;
	}

	/** 返回当前叶节点 `id`；空会话返回 `null`。 */
	getLeafId(): string | null {
		return this.leafId;
	}

	/** 返回全部条目（不含首行 `session` 头）。 */
	getEntries(): SessionEntry[] {
		return this.fileEntries.filter((item): item is SessionEntry => item.type !== "session");
	}

	/** 返回累计条目数量（不含首行 `session` 头）。 */
	getEntryCount(): number {
		return this.byId.size;
	}

	/** 按节点 `id` 查找单个条目。 */
	getEntry(id: string): SessionEntry | undefined {
		return this.byId.get(id);
	}

	/** 判断当前会话是否已包含至少一条 `user` 或 `assistant` 消息，用于触发延迟 flush。 */
	private hasConversation(): boolean {
		return this.fileEntries.some(
			(item) =>
				item.type === "message" &&
				(item.message.role === "user" || item.message.role === "assistant"),
		);
	}

	/**
	 * 将新追加的条目写入磁盘：
	 * - 尚未 flush 时，若 `hasConversation()` 仍为 `false` 则暂不落盘；一旦满足条件则建目录、
	 *   用独占创建模式（`"wx"`）写入 `fileEntries` 中的全部行（header + 已累计条目）并置 `flushed = true`；
	 * - 已 flush 后，直接用 `appendFileSync()` 追加当前单行 JSONL。
	 */
	private persistEntry(entry: SessionEntry): void {
		if (!this.persist || !this.sessionFile) {
			return;
		}
		if (!this.flushed) {
			if (!this.hasConversation()) {
				return;
			}
			mkdirSync(dirname(this.sessionFile), { recursive: true });
			const fd = openSync(this.sessionFile, "wx");
			try {
				for (const item of this.fileEntries) {
					writeFileSync(fd, `${JSON.stringify(item)}\n`, "utf8");
				}
			} finally {
				closeSync(fd);
			}
			this.flushed = true;
			return;
		}
		appendFileSync(this.sessionFile, `${JSON.stringify(entry)}\n`, "utf8");
	}

	/** 将任意节点追加为当前叶节点的子节点，推进 `leafId` 并在落盘失败时回滚内存树。 */
	private appendEntry(entry: SessionEntry): string {
		const previousLeafId = this.leafId;
		this.fileEntries.push(entry);
		this.byId.set(entry.id, entry);
		this.leafId = entry.id;
		try {
			if (this.persist && this.sessionFile) {
				this.persistEntry(entry);
			}
		} catch (error) {
			// 落盘失败时回滚内存树，避免后续条目指向磁盘上不存在的父节点。
			this.fileEntries.pop();
			this.byId.delete(entry.id);
			this.leafId = previousLeafId;
			throw error;
		}
		return entry.id;
	}

	/** 将新消息追加为当前叶节点的子节点，推进 `leafId` 并在持久化模式下落盘。 */
	appendMessage(message: AgentMessage): string {
		const entry: SessionMessageEntry = {
			type: "message",
			id: generateEntryId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
			message,
		};
		return this.appendEntry(entry);
	}

	/** 将上下文压缩摘要追加为当前叶节点的子节点，不删改任何旧条目。 */
	appendCompaction(summary: string, firstKeptEntryId: string, tokensBefore: number): string {
		const entry: CompactionEntry = {
			type: "compaction",
			id: generateEntryId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
			summary,
			firstKeptEntryId,
			tokensBefore,
		};
		return this.appendEntry(entry);
	}

	/**
	 * 将当前叶节点指针 `leafId` 拨回指定历史条目，使后续追加的消息在同一份文件中长出新分支。
	 */
	branch(entryId: string): void {
		// 1. 检查 this.byId.has(entryId)，不存在时抛出明确错误；
		if (!this.byId.has(entryId)) {
			throw new Error(`无法分叉：未找到历史条目 ${entryId}`);
		}
		// 2. 将 this.leafId 更新为 entryId（不修改任何既有条目）。
		this.leafId = entryId;
	}

	/**
	 * 返回从根到目标节点（默认当前 `leafId`）的有序路径。
	 */
	getBranch(fromId?: string): SessionEntry[] {
		// 1. 确定起点 targetId = fromId ?? this.leafId；若为 null 则返回空数组；
		const targetId = fromId ?? this.leafId;
		if (!targetId) {
			return [];
		}

		// 2. 从 this.byId.get(targetId) 出发沿 parentId 向上遍历（注意用 Set 防环），收集经过的条目；
		const path: SessionEntry[] = [];
		const visited = new Set<string>();
		let current = this.byId.get(targetId);

		while (current && !visited.has(current.id)) {
			visited.add(current.id);
			path.push(current);
			current = current.parentId ? this.byId.get(current.parentId) : undefined;
		}

		// 3. 将结果反转为“从根到叶”的顺序返回。
		path.reverse();
		return path;
	}

	/**
	 * 根据当前活跃分支重建应发送给模型的消息上下文：
	 * - 若当前分支不含 `compaction` 条目，直接按顺序返回分支上的全部 `message`；
	 * - 若存在 `compaction` 条目，取最新一条将其 `summary` 包装为前置 `user` 消息，
	 *   再依次拼接从 `firstKeptEntryId` 起保留的近期消息与压缩后新增的消息。
	 */
	buildSessionContext(): SessionContext {
		if (!this.leafId) {
			return { messages: [] };
		}
		const path = this.getBranch(this.leafId);

		// 查找当前分支上最新一条 compaction 条目。
		let latestCompactionIndex = -1;
		for (let i = path.length - 1; i >= 0; i--) {
			if (path[i]?.type === "compaction") {
				latestCompactionIndex = i;
				break;
			}
		}

		// 没有压缩条目时，沿用原有逻辑直接返回全部消息。
		if (latestCompactionIndex === -1) {
			const messages: AgentMessage[] = [];
			for (const entry of path) {
				if (entry.type === "message") {
					messages.push(entry.message);
				}
			}
			return { messages };
		}

		// 1. 取出 latestCompaction = path[latestCompactionIndex]（type === "compaction"），
		//    构造首条摘要消息；
		const latestCompaction = path[latestCompactionIndex];
		if (!latestCompaction || latestCompaction.type !== "compaction") {
			return { messages: [] };
		}

		const messages: AgentMessage[] = [
			{
				role: "user",
				content: COMPACTION_SUMMARY_PREFIX + latestCompaction.summary + COMPACTION_SUMMARY_SUFFIX,
				timestamp: Date.parse(latestCompaction.timestamp) || Date.now(),
			},
		];

		// 2. 在 path[0..latestCompactionIndex) 中找到 id === latestCompaction.firstKeptEntryId 的下标，
		//    将从该下标到 latestCompactionIndex 之间的所有 message 条目加入结果；
		let foundFirstKept = false;
		for (let i = 0; i < latestCompactionIndex; i++) {
			const entry = path[i];
			if (!entry) continue;
			if (entry.id === latestCompaction.firstKeptEntryId) {
				foundFirstKept = true;
			}
			if (foundFirstKept && entry.type === "message") {
				messages.push(entry.message);
			}
		}

		// 3. 再将 path[latestCompactionIndex + 1 .. path.length) 之间（压缩之后新产生）的所有 message 条目加入结果并返回。
		for (let i = latestCompactionIndex + 1; i < path.length; i++) {
			const entry = path[i];
			if (entry?.type === "message") {
				messages.push(entry.message);
			}
		}

		return { messages };
	}
}
