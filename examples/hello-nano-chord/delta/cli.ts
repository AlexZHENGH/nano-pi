import { runDeltaDemo } from "./delta.ts";

/** 运行 11.2 本地对照示例，打印最小差分操作、重放副本与结构共享结果。 */
function main() {
	const result = runDeltaDemo();

	console.log("=== nano-chord/delta 差分追踪对照 ===");
	console.log(`ops (${result.ops.length}): ${JSON.stringify(result.ops)}`);
	console.log(`next.output: ${JSON.stringify(result.next.output)}`);
	console.log(`next.items: ${JSON.stringify(result.next.items)}`);
	console.log(`replica.meta: ${JSON.stringify(result.replica.meta)}`);
	console.log(`sharedUnchangedRef: ${result.sharedUnchangedRef}`);
}

main();
