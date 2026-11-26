import { expect, it } from "vitest";
import { runComplete } from "./complete.ts";
import { createReplyFixture } from "./demo.ts";

it.skip("把用户消息交给模型并输出完整回复", async () => {
	const prompt = "用一句话介绍白茶。";
	const receivedMessages: unknown[] = [];
	const output: string[] = [];
	const { provider, model } = createReplyFixture(
		["白茶轻微发酵。", "茶汤清甜。"],
		(messages) => receivedMessages.push(...messages),
	);

	await runComplete(provider, model, prompt, (line) => output.push(line));

	expect(receivedMessages).toEqual([
		{ role: "user", content: prompt, timestamp: expect.any(Number) },
	]);
	expect(output).toEqual(["白茶轻微发酵。\n茶汤清甜。"]);
});
