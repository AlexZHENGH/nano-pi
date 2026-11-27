import {
	contentText,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { openingHoursTool, runOpeningHours } from "./opening-hours.ts";

/**
 * 用固定工具调用和真实查询结果演示两次模型请求。
 * @param writeLine 接收终端输出的函数。
 * @param tokensPerSecond Faux 发出回复片段的速度，用来模拟等待模型的时间。
 * @returns 模型发出的每次工具调用和应用回传的结果。
 */
export async function runOpeningHoursDemo(
	writeLine: (line: string) => void,
	tokensPerSecond?: number,
) {
	const faux = fauxProvider({ tokensPerSecond });
	faux.setResponses([
		fauxAssistantMessage(
			fauxToolCall(
				openingHoursTool.name,
				{ branch: "北馆" },
				{ id: "hours-1" },
			),
			{ stopReason: "toolUse" },
		),
		(context) => {
			// 根据第二次请求实际携带的工具结果生成最终回复。
			const result = context.messages.at(-1);
			if (result?.role !== "toolResult")
				throw new Error("缺少开馆时间查询结果。");
			return fauxAssistantMessage(
				`北馆今天的开放时间为 ${contentText(result.content)}。`,
			);
		},
	]);
	const models = createModels();
	models.setProvider(faux.provider);
	return runOpeningHours(models, faux.getModel(), writeLine);
}
