import { runCodemodeAuditDemo } from "./codemode.ts";

const live = process.argv.includes("--live");
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

console.log(
	`=== 15.4 pi-codemode 沙箱批量巡检演示（模式：${live ? "live" : "scripted"}）===`,
);
console.log(
	"[User] 请用 codemode 批量扫描 src/ 下三个文件的 TODO 并存入 store，测试 .env 是否受保护，再依据记录把 src/config.ts 的端口改为 8080。",
);

let inThinking = false;
let inText = false;

const result = await runCodemodeAuditDemo({
	live,
	chunkDelayMs: 12,
	onStreamEvent(event) {
		if (event.type === "thinking_start") {
			inThinking = true;
			process.stdout.write(`\n${DIM}[Thinking] `);
		} else if (event.type === "thinking_delta") {
			process.stdout.write(event.delta);
		} else if (event.type === "thinking_end" && inThinking) {
			inThinking = false;
			process.stdout.write(`${RESET}\n`);
		} else if (event.type === "text_start") {
			inText = true;
			process.stdout.write("\n[Assistant] ");
		} else if (event.type === "text_delta") {
			process.stdout.write(event.delta);
		} else if (event.type === "text_end" && inText) {
			inText = false;
			process.stdout.write("\n");
		} else if (event.type === "toolcall_end") {
			if (event.toolCall.name === "codemode") {
				const code = String(event.toolCall.arguments.code ?? "").trim();
				console.log(`\n[ToolCall] codemode (${code.length} chars):`);
				for (const line of code.split("\n")) {
					console.log(`  | ${line}`);
				}
			} else {
				console.log(
					`\n[ToolCall] ${event.toolCall.name}(${JSON.stringify(event.toolCall.arguments)})`,
				);
			}
		}
	},
});

console.log("\n=== 沙箱嵌套调用审计（result.calls）===");
result.executions.forEach((exec, idx) => {
	const callList = exec.calls.map((c) => `${c.name}:${c.status}`).join(", ");
	console.log(
		`  第 ${idx + 1} 次执行 [${exec.ok ? "OK" : "ERR"}]: ${callList}`,
	);
});

console.log("\n=== 持久化 CodemodeStoreDoc 快照 ===");
console.log(JSON.stringify(result.persistedStore, null, 2));

console.log("\n=== 工作区文件 Diff (src/config.ts) ===");
console.log(result.configDiff);
