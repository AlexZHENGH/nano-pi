import {
	type Context,
	contentText,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
} from "@earendil-works/pi-ai";

const demoReplies = [
	"葡萄牙的贝伦塔，里斯本特茹河边的一座老航标。",
	"意大利的罗马斗兽场，古罗马最大的圆形竞技场。",
	"希腊的帕特农神庙，雅典卫城山顶的大理石神庙。",
];

/** 网页演示已经运行过几次，用来轮换预设回复。 */
let demoCall = 0;

/**
 * 为网页演示和验收测试准备一条固定回复。
 * @param textParts 按顺序返回的文本块。
 * @param onRequest 观察实际送到 provider 的消息。
 * @param tokensPerSecond 按每秒字数放慢回复，让演示像真实请求一样有等待。
 * @returns 可注册的 provider 及其模型。
 */
export function createReplyFixture(
	textParts: string[],
	onRequest?: (messages: Context["messages"]) => void,
	tokensPerSecond?: number,
) {
	const faux = fauxProvider({ tokensPerSecond });
	faux.setResponses([
		(context) => {
			onRequest?.(context.messages);
			return fauxAssistantMessage(textParts.map(fauxText));
		},
	]);
	return { provider: faux.provider, model: faux.getModel() };
}

/**
 * 在网页上演示一条完整模型回复。
 * @param writeLine 向网页终端输出一行。
 */
export async function runCompleteDemo(
	writeLine: (line: string) => void,
): Promise<void> {
	const prompt = "说一个欧洲国家，和它最著名的景点。";

	// 每次运行轮到下一条预设回复，连点两次就能比较措辞。
	const { provider, model } = createReplyFixture(
		[demoReplies[demoCall++ % demoReplies.length]],
		undefined,
		20,
	);
	const models = createModels();
	models.setProvider(provider);

	writeLine(`[User] ${prompt}`);
	const reply = await models.complete(model, {
		messages: [
			{
				role: "user",
				content: prompt,
				timestamp: Date.now(),
			},
		],
	});
	writeLine(`[Assistant] ${contentText(reply.content)}`);
}
