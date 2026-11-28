import { contentText, createModels } from "nano-pi-ai";
import { readCompatibleModel } from "../shared/compatible-model.ts";

const { provider, model } = readCompatibleModel(process.env);
const models = createModels();
models.setProvider(provider);

const prompt = "说一个欧洲国家，和它最著名的景点。";
// 沿用 2.1 的调用方式和输出，直接对照两个包的行为。
console.log(`[User] ${prompt}`);
const reply = await models.complete(model, {
	messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
});
console.log(`[Assistant] ${contentText(reply.content)}`);
