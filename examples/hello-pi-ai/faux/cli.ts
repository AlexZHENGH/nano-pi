import { fauxExample, writeFauxConversation } from "./demo.ts";
import { inspectFauxComplete } from "./faux-complete.ts";

try {
	const { receivedMessages, reply } = await inspectFauxComplete(
		fauxExample.prompt,
		fauxExample.replyTextParts,
	);
	writeFauxConversation(reply, console.log);
	console.log("context.messages");
	console.log(JSON.stringify(receivedMessages, null, 2));
	console.log("reply.content");
	console.log(JSON.stringify(reply.content, null, 2));
} catch (error) {
	// 保留练习入口的出错提示，便于在终端定位未完成的函数。
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
