import { isChordError } from "nano-chord";
import { runObjectsDemo } from "./objects.ts";

/** 运行 11.1 本地对照示例，检验 nano-chord 的合约注册、复用与边界校验。 */
async function main() {
	try {
		const demo = await runObjectsDemo();

		console.log("=== nano-chord 合约与活引用对照运行 ===");
		for (const event of demo.events) {
			console.log(`- ${event}`);
		}
		console.log(`clock.started: ${demo.clockStarted}`);
		console.log(`greeter.language: ${demo.language}`);
		console.log(`greeter.greet: ${demo.greeting}`);
		console.log(`sameInstance: ${demo.sameInstance}`);
		console.log(`invalidErrorCode: ${demo.invalidErrorCode}`);
		console.log(`releasedErrorCode: ${demo.releasedErrorCode}`);
	} catch (error) {
		if (isChordError(error, "not_found")) {
			console.log(`尚未完成实现：${error.message}`);
			console.log("请先补全 packages/nano-chord/src/host.ts 中的 TODO。");
			return;
		}
		throw error;
	}
}

await main();
