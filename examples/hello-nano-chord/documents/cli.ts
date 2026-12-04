import { runDocumentsDemo } from "./documents.ts";

/** 运行 11.3 本地对照示例，检验 nano-chord 的事务文档、派生与背压监听。 */
async function main() {
	try {
		const demo = await runDocumentsDemo();

		console.log("=== nano-chord 事务文档与监听对照 ===");
		console.log(`titles: ${JSON.stringify(demo.titles)}`);
		console.log(`count: ${demo.count}`);
		console.log(`firstNote: ${demo.firstNote}`);
		console.log(`rolledBack: ${demo.rolledBack}`);
		console.log(`mapShared 计算记录: ${JSON.stringify(demo.computedTitles)}`);
		console.log(`watch 收到帧数: ${demo.watchOps.length}`);
		console.log(`慢监听器折叠后帧数: ${demo.slowFrameCount}`);
		console.log(`replayed.items 数量: ${demo.replayed.items.length}`);
	} catch (error) {
		if (error instanceof Error && error.message.includes("尚未实现")) {
			console.log(`尚未完成实现：${error.message}`);
			console.log(
				"请先补全 packages/nano-chord/src/state.ts 与 documents.ts 中的 TODO。",
			);
			return;
		}
		throw error;
	}
}

await main();
