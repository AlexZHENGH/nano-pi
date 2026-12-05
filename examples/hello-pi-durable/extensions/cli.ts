import { GUARDED_TODO_PROMPT, runGuardedTodoSession } from "./extensions.ts";

const live = process.argv.includes("--live");

console.log(
	`=== 受守卫保护的旅行准备清单会话（模式：${live ? "live" : "faux"}）===`,
);
console.log(`[User] ${GUARDED_TODO_PROMPT}`);

let thinkingStarted = false;
let textStarted = false;

const result = await runGuardedTodoSession({
	live,
	onThinkingDelta(delta) {
		if (!thinkingStarted) {
			thinkingStarted = true;
			process.stdout.write("\x1b[2m[Thinking] ");
		}
		process.stdout.write(delta);
	},
	onTextDelta(delta) {
		if (!textStarted) {
			textStarted = true;
			if (thinkingStarted) {
				process.stdout.write("\x1b[0m\n");
			}
			process.stdout.write("[Assistant] ");
		}
		process.stdout.write(delta);
	},
});

if (thinkingStarted && !textStarted) {
	process.stdout.write("\x1b[0m");
}

process.stdout.write("\n---\n");
console.log("已落盘工具执行记录：");
for (const tool of result.toolResults) {
	const flag = tool.diagnosticCodes.includes("blocked")
		? "BLOCKED"
		: tool.isError
			? "ERROR"
			: "OK";
	console.log(`  [${flag}] ${tool.toolName} -> ${tool.text}`);
}
console.log(
	`持久化 TodoDoc (app.todo) 快照：${JSON.stringify({ items: result.todos })}`,
);
