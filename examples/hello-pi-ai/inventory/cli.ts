import { createModels } from "@earendil-works/pi-ai";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { getStock } from "./stock.ts";
import { answerStockQuestion } from "./tool.ts";

try {
	const { provider, model } = readCompatibleModel(process.env);
	const models = createModels();
	models.setProvider(provider);

	const prompt =
		"请用工具查询编号 KB-75 和 MOUSE-02 的可用库存，分别告诉我件数。";
	console.log(`[User] ${prompt}`);
	await answerStockQuestion(models, model, prompt, getStock, console.log);
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
