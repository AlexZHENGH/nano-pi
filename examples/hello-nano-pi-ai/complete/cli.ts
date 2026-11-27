import { contentText, openAICompletionsApi } from "nano-pi-ai";
import { readCompatibleModel } from "../shared/compatible-model.ts";

const prompt = "说一个欧洲国家，和它最著名的景点。";
const { model, apiKey } = readCompatibleModel(process.env);
const api = openAICompletionsApi();

// 沿用原例子的问句和输出，方便用同一次问答对照两个包。
console.log(`[User] ${prompt}`);
const reply = await api.complete(
	model,
	{ messages: [{ role: "user", content: prompt, timestamp: Date.now() }] },
	{ apiKey },
);
console.log(`[Assistant] ${contentText(reply.content)}`);
