import type { ConversationId } from "./types.ts";

/**
 * 安全提取异常文本，避免 `String(Object.create(null))` 等情况抛出二次异常。
 */
export function errorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	try {
		return String(error);
	} catch {
		return Object.prototype.toString.call(error);
	}
}

/** 对话正在执行中且提交策略为 `whenBusy: "reject"` 时抛出的错误。 */
export class ConversationBusy extends Error {
	readonly conversationId: ConversationId;

	constructor(conversationId: ConversationId) {
		super(`Conversation ${conversationId} is busy`);
		this.name = "ConversationBusy";
		this.conversationId = conversationId;
	}
}

/** 在只读模式下尝试写入持久化存储时抛出的错误。 */
export class ReadOnlySession extends Error {
	constructor(what: string) {
		super(`Read-only Harness: ${what} refused`);
		this.name = "ReadOnlySession";
	}
}
