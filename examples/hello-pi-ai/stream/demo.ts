import {
	type Api,
	type AssistantMessage,
	type Context,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	type Model,
	type Provider,
} from "@earendil-works/pi-ai";
import { fauxExample } from "../faux/demo.ts";

/**
 * 为网页和命令行准备同一条请求，方便对照不同 provider 的分段。
 * @param provider 本次调用使用的 provider。
 * @param model 对应的模型。
 * @returns 已登记 provider 的 Models、本次使用的模型和上下文。
 */
export function prepareStreamRequest(provider: Provider, model: Model<Api>) {
	const models = createModels();
	models.setProvider(provider);
	const context: Context = {
		messages: [
			{ role: "user", content: fauxExample.prompt, timestamp: Date.now() },
		],
	};
	return { models, model, context };
}

/** 给网页准备一条分段和播放速度固定的 Faux 回复。 */
export function prepareFauxStreamRequest() {
	const faux = fauxProvider({
		tokenSize: { min: 1, max: 1 },
		tokensPerSecond: 4,
	});
	faux.setResponses([
		fauxAssistantMessage(fauxExample.replyTextParts.map(fauxText)),
	]);
	return prepareStreamRequest(faux.provider, faux.getModel());
}

/**
 * 即使练习未完成，网页也能独立演示 Pi 的文本流。
 * @param onText 将新收到的文字追加到网页终端。
 * @returns 流结束时的助手消息。
 */
export async function runStreamDemo(
	onText: (delta: string) => void,
): Promise<AssistantMessage> {
	const { models, model, context } = prepareFauxStreamRequest();
	const stream = models.stream(model, context);
	for await (const event of stream) {
		if (event.type === "text_delta") onText(event.delta);
	}
	return stream.result();
}
