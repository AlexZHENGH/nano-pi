// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后删除这一行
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
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	conversationId: ConversationId,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	existingSubmissionId: string | undefined,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	activeSubmissionId: string | undefined,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	whenBusy: WhenBusyPolicy,
): SubmissionAdmissionDecision {
	// 先做 requestId 幂等判断，再在对话忙碌时按 whenBusy 策略分发或拒绝。
	// TODO: 实现提交入口的 requestId 幂等去重与 whenBusy 分发策略
	throw new Error("请先实现 decideSubmissionAdmission() 中的幂等与并发控制策略。");
}
