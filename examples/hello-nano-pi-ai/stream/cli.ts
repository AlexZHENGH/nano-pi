import { createModels } from "nano-pi-ai";
import { readCompatibleModel } from "../shared/compatible-model.ts";

const { provider, model } = readCompatibleModel(process.env);
const models = createModels();
models.setProvider(provider);

const prompt = "说一个欧洲国家，和它最著名的景点。";
console.log(`[User] ${prompt}`);
process.stdout.write("[Assistant] ");

const stream = models.stream(model, {
	messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
});
for await (const event of stream) {
	if (event.type === "text_delta") {
		process.stdout.write(event.delta);
	}
}
process.stdout.write("\n");

const reply = await stream.result();
if (reply.stopReason === "error") {
	throw new Error(reply.errorMessage ?? "流式请求失败。");
}
console.log(reply.content);
