import { readCompatibleModel } from "../shared/compatible-model.ts";
import { runComplete } from "./complete.ts";

const prompt = "说一个欧洲国家，和它最著名的景点。";
const { provider, model } = readCompatibleModel(process.env);

// 和网页演示打同样的两行，只是回复来自真实模型。
console.log(`[User] ${prompt}`);
await runComplete(provider, model, prompt, (line) =>
	console.log(`[Assistant] ${line}`),
);
