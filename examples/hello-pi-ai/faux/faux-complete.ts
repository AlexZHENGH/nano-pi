import {
	type AssistantMessage,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	type Message,
} from "@earendil-works/pi-ai";

/** 同一次调用中，provider 收到的消息和 Pi 返回的完整回复。 */
export type FauxCompletion = {
	receivedMessages: Message[];
	reply: AssistantMessage;
};

/**
 * 用 Faux 运行一次可重复的模型调用，保留请求和回复供调用方查看。
 * @param prompt 发给 Faux 的用户消息。
 * @param replyTextParts 按顺序组成预设回复的文本块。
 * @returns provider 实际收到的消息和完整的助手消息。
 */
export async function inspectFauxComplete(
	prompt: string,
	replyTextParts: string[],
): Promise<FauxCompletion> {
	let receivedMessages: Message[] = [];
	const faux = fauxProvider();

	// 在回复回调中观察到的是 Pi 实际交给 provider 的消息。
	faux.setResponses([
		(context) => {
			receivedMessages = context.messages;
			return fauxAssistantMessage(replyTextParts.map(fauxText));
		},
	]);

	const models = createModels();
	models.setProvider(faux.provider);
	const reply = await models.complete(faux.getModel(), {
		messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
	});
	return { receivedMessages, reply };
}
