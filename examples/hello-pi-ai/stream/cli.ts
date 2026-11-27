import { fauxExample } from "../faux/demo.ts";
import { readCompatibleModel } from "../shared/compatible-model.ts";
import { prepareStreamRequest } from "./demo.ts";
import { streamText } from "./stream-text.ts";

try {
	const { provider, model } = readCompatibleModel(process.env);
	const { models, context } = prepareStreamRequest(provider, model);

	console.log(`[User] ${fauxExample.prompt}`);
	process.stdout.write("[Assistant] ");
	const reply = await streamText(models, model, context, (delta) => {
		process.stdout.write(delta);
	}).finally(() => {
		process.stdout.write("\n");
	});
	if (reply.stopReason === "error" || reply.stopReason === "aborted") {
		throw new Error(reply.errorMessage ?? "模型请求未完成。");
	}
	console.log("reply.content");
	console.log(JSON.stringify(reply.content, null, 2));
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
