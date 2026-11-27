import { expect, it } from "vitest";
import { inspectFauxComplete } from "./faux-complete.ts";

it.skip("保留 Faux 收到的用户消息和回复中的两个文本块", async () => {
	const { receivedMessages, reply } = await inspectFauxComplete(
		"用两句话介绍白茶。",
		["白茶是微发酵茶。", "茶汤清甜。"],
	);

	expect(receivedMessages).toEqual([
		{
			role: "user",
			content: "用两句话介绍白茶。",
			timestamp: expect.any(Number),
		},
	]);
	expect(reply).toMatchObject({ role: "assistant", provider: "faux" });
	expect(reply.content).toEqual([
		{ type: "text", text: "白茶是微发酵茶。" },
		{ type: "text", text: "茶汤清甜。" },
	]);
});
