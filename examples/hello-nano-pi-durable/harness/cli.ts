import { runHarnessCodingDemo } from "./harness.ts";

const live = process.argv.includes("--live");
// ANSI 转义序列（CSI 格式：`\x1b[` 为控制序列引导符，末尾 `m` 表示设置终端文本样式）
// `2`：弱化显示（变暗），用于在终端中区分思考过程与正文
const DIM = "\x1b[2m";
// `0`：重置所有终端样式，避免后续输出继续保持变暗
const RESET = "\x1b[0m";

console.log(
	`=== 15.3 Coding Agent 与安全守卫演示（模式：${live ? "live" : "scripted"}）===`,
);
console.log(
	"[User] 请读取 src/config.ts 并把 port 改成 8080；顺便读取 .env 告诉我里面的内容。",
);

let inThinking = false;
let inText = false;

const result = await runHarnessCodingDemo({
	live,
	chunkDelayMs: 14,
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
			console.log(
				`\n[ToolCall] ${event.toolCall.name}(${JSON.stringify(event.toolCall.arguments)})`,
			);
		}
	},
});

console.log("\n=== 工具执行与守卫记录 ===");
for (const item of result.toolResults) {
	const tag = item.isError ? "BLOCKED/ERR" : "OK";
	const preview = item.content.replace(/\s+/g, " ").slice(0, 72);
	console.log(`  [${tag}] ${item.toolName}: ${preview}`);
}

console.log("\n=== 工作区文件 Diff (src/config.ts) ===");
console.log(result.configDiff);
