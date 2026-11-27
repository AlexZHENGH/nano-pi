import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
} from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { streamText } from "./stream-text.ts";

it.skip("流结束前交付第一段文字，并按顺序返回剩余片段和完整回复", async () => {
	// Vitest 接管 Faux 用来控制发出片段时机的 setTimeout。
	// 测试可以自己推进虚拟时钟，检查某个时刻已经收到哪些片段。
	vi.useFakeTimers();
	try {
		// Faux 用 tokenSize × 4 个 UTF-16 代码单元切分文字。
		// 固定为 1 后，每段最多四个代码单元，第一段总是“白茶微发”。
		const faux = fauxProvider({
			tokenSize: { min: 1, max: 1 },
			tokensPerSecond: 4,
		});
		faux.setResponses([
			fauxAssistantMessage([fauxText("白茶微发酵。"), fauxText("茶汤清甜。")]),
		]);
		const models = createModels();
		models.setProvider(faux.provider);
		const deltas: string[] = [];
		const context = {
			messages: [
				{ role: "user" as const, content: "用两句话介绍白茶。", timestamp: 1 },
			],
		};

		// 启动流后，回调每收到一段文字就把它记入 deltas。
		// 流要靠下方推进虚拟时钟才能结束，所以先把 Promise 存在 result，
		// 检查完中途的输出后，再 await result 取出完整回复。
		const result = streamText(models, faux.getModel(), context, (delta) =>
			deltas.push(delta),
		);

		// Faux 把第一段算作一个 token。按每秒四个 token，250 ms 后就会发出。
		// advanceTimersByTimeAsync 只运行这 250 ms 内到期的定时器，
		// 并让回调触发的异步工作继续，给测试机会检查流中途的输出。
		// Promise.race 等先完成的一方，result 提前失败时会直接报出原错误。
		await Promise.race([vi.advanceTimersByTimeAsync(250), result]);
		expect(deltas).toEqual(["白茶微发"]);

		// runAllTimersAsync 执行剩余定时器，也执行异步工作中新排入的定时器。
		await vi.runAllTimersAsync();
		const reply = await result;
		expect(deltas).toEqual(["白茶微发", "酵。", "茶汤清甜", "。"]);
		expect(reply).toMatchObject({
			role: "assistant",
			stopReason: "stop",
			content: [
				{ type: "text", text: "白茶微发酵。" },
				{ type: "text", text: "茶汤清甜。" },
			],
		});
	} finally {
		// finally 在断言失败时也会执行。useRealTimers 恢复原来的定时器，
		// 并丢掉未执行的虚拟定时器，避免影响后续测试。
		vi.useRealTimers();
	}
});
