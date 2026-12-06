import { ConversationBusy } from "../errors.ts";
import type { ConversationId } from "../types.ts";
import type { SubmissionAdmissionDecision, WhenBusyPolicy } from "./types.ts";

/**
 * 根据 `requestId` 幂等记录与当前活跃提交状态，决定新提交的准入行为。
 *
 * 规则：
 * 1. 若 `existingSubmissionId` 非空（说明该 `requestId` 已提交过），直接返回 `{ kind: "reuse", submissionId: existingSubmissionId }`；
 * 2. 若 `activeSubmissionId` 为空（当前对话空闲），直接返回 `{ kind: "start" }`；
 * 3. 若当前对话忙碌：
 *    - `whenBusy === "reject"`：抛出 `new ConversationBusy(conversationId)`；
 *    - `whenBusy === "steer"`：返回 `{ kind: "steer", targetSubmissionId: activeSubmissionId }`；
 *    - `whenBusy === "queue"`：返回 `{ kind: "queue" }`。
 */
export function decideSubmissionAdmission(
	conversationId: ConversationId,
	existingSubmissionId: string | undefined,
	activeSubmissionId: string | undefined,
	whenBusy: WhenBusyPolicy,
): SubmissionAdmissionDecision {
	// 1. 优先按 requestId 幂等复用已有提交，避免网络重试触发并发冲突。
	if (existingSubmissionId !== undefined) {
		return { kind: "reuse", submissionId: existingSubmissionId };
	}

	// 2. 当前对话空闲时直接启动新回合。
	if (activeSubmissionId === undefined) {
		return { kind: "start" };
	}

	// 3. 当前对话忙碌时按 whenBusy 策略拒绝、转向或排队。
	if (whenBusy === "reject") {
		throw new ConversationBusy(conversationId);
	}
	if (whenBusy === "steer") {
		return { kind: "steer", targetSubmissionId: activeSubmissionId };
	}
	return { kind: "queue" };
}
