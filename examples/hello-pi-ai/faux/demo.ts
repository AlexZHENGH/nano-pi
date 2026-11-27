import {
	type AssistantMessage,
	contentText,
	createModels,
	type Message,
} from "@earendil-works/pi-ai";
import { createReplyFixture } from "../complete/demo.ts";
import type { FauxCompletion } from "./faux-complete.ts";

/** 网页和命令行使用同一条问题和同一份预设回复。 */
export const fauxExample = {
	prompt: "说一个欧洲国家，和它最著名的景点。",
	replyTextParts: ["意大利。", "罗马斗兽场是它最著名的景点之一。"],
};

/**
 * 在网页上观察一次完整调用，使用已能独立运行的 Faux 夹具。
 * @returns 来自同一次调用的请求消息和助手回复。
 */
export async function runFauxDemo(): Promise<FauxCompletion> {
	let receivedMessages: Message[] = [];
	const { provider, model } = createReplyFixture(
		fauxExample.replyTextParts,
		(messages) => {
			receivedMessages = messages;
		},
	);

	const models = createModels();
	models.setProvider(provider);
	const reply = await models.complete(model, {
		messages: [
			{ role: "user", content: fauxExample.prompt, timestamp: Date.now() },
		],
	});
	return { receivedMessages, reply };
}

/**
 * 将这次调用的对话文字写入终端，原始内容块继续由调用方持有。
 * @param reply Pi 返回的助手消息。
 * @param writeLine 把一行文字交给网页终端或命令行。
 */
export function writeFauxConversation(
	reply: AssistantMessage,
	writeLine: (line: string) => void,
): void {
	writeLine(`[User] ${fauxExample.prompt}`);
	writeLine(`[Assistant] ${contentText(reply.content, " ")}`);
}
