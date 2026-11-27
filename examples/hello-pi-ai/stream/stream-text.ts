import type {
	Api,
	AssistantMessage,
	Context,
	Model,
	Models,
} from "@earendil-works/pi-ai";

/**
 * 逐段交付文本增量，并在流结束后返回完整回复。
 * @param models 已登记 provider 的模型集合。
 * @param model 本次请求使用的模型描述。
 * @param context 发给模型的对话上下文。
 * @param onText 收到文本增量时调用的输出函数。
 * @returns Pi 提供的最终助手消息。
 */
export async function streamText(
	models: Models,
	model: Model<Api>,
	context: Context,
	onText: (delta: string) => void,
): Promise<AssistantMessage> {
	const stream = models.stream(model, context);

	// 让调用方在最终消息可用之前就能显示收到的文字。
	for await (const event of stream) {
		if (event.type === "text_delta") {
			onText(event.delta);
		}
	}
	return stream.result();
}
