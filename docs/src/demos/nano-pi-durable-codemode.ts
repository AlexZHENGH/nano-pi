/** 15.4 网页演示的快照：展示沙箱嵌套调用、持久化 store 与文件 diff。 */
export type CodemodeWebSnapshot = {
	readonly title: string;
	readonly calls: readonly string[];
	readonly store: Record<string, unknown>;
	readonly diff: string;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

async function streamText(
	write: (chunk: string) => void,
	text: string,
	chunkSize = 5,
	delayMs = 22,
): Promise<void> {
	for (let i = 0; i < text.length; i += chunkSize) {
		write(text.slice(i, i + chunkSize));
		await sleep(delayMs);
	}
}

/** 演示 15.4 pi-codemode 沙箱批量巡检、beforeTool 守卫拦截与 CodemodeStoreDoc 持久化。 */
export async function runCodemodeWebDemo(
	writeLine: (line: string) => void,
	write: (chunk: string) => void,
	onSnapshot: (snapshot: CodemodeWebSnapshot) => void,
): Promise<void> {
	writeLine(
		"[User] 请用 codemode 批量扫描 src/ 下三个文件的 TODO 并存入 store，测试 .env 是否受保护，再依据记录把 src/config.ts 的端口改为 8080。",
	);
	await sleep(100);

	write(`${DIM}[Thinking] `);
	await streamText(
		write,
		"用 codemode 在沙箱内一次循环读取 3 个源码文件提取 TODO 并 store('audit', ...)，避免把 3 份完整源码都塞进上下文。",
	);
	writeLine(RESET);
	writeLine("[ToolCall] codemode:");
	writeLine('  | const files = ["src/api.ts", "src/auth.ts", "src/config.ts"];');
	writeLine("  | const todos = [];");
	writeLine("  | for (const path of files) {");
	writeLine("  |   const content = await tools.read({ path });");
	writeLine('  |   for (const line of content.split("\\n")) {');
	writeLine('  |     if (line.includes("TODO:")) todos.push({ path, line: line.trim() });');
	writeLine("  |   }");
	writeLine("  | }");
	writeLine(
		'  | try { await tools.read({ path: ".env" }); } catch (err) { envBlocked = err.message; }',
	);
	writeLine('  | store("audit", { scanned: files.length, todos, envBlocked });');
	writeLine("  | return { count: todos.length };");
	await sleep(220);
	writeLine("  第 1 次执行 [OK]: read:ok, read:ok, read:ok, read:error (.env 已被守卫拦截)");

	await sleep(150);
	write(`${DIM}[Thinking] `);
	await streamText(
		write,
		"巡检摘要已持久化到 audit，现在再调一次 codemode，从 load('audit') 读出目标文件并修复 src/config.ts。",
	);
	writeLine(RESET);
	writeLine("[ToolCall] codemode:");
	writeLine('  | const audit = load("audit");');
	writeLine(
		'  | await tools.edit({ path: "src/config.ts", oldText: "  port: 3000, // TODO: 生产环境改为 8080", newText: "  port: 8080," });',
	);
	writeLine('  | store("fixed", ["src/config.ts"]);');
	writeLine("  | return { fixed: true };");
	await sleep(180);
	writeLine("  第 2 次执行 [OK]: edit:ok");

	await sleep(140);
	write("[Assistant] ");
	await streamText(
		write,
		"已通过 codemode 沙箱一次性扫描 3 个源码文件（发现 2 处 TODO），并基于持久化 audit 记录将 src/config.ts 的端口更新为 8080。沙箱内对 .env 的读取同样被 beforeTool 安全守卫拦截。",
	);
	writeLine("");

	const diff = [
		"--- a/src/config.ts",
		"+++ b/src/config.ts",
		"  export const serverConfig = {",
		'    host: "127.0.0.1",',
		"-   port: 3000, // TODO: 生产环境改为 8080",
		"+   port: 8080,",
		"  };",
	].join("\n");

	writeLine("");
	writeLine("=== 工作区文件 Diff (src/config.ts) ===");
	for (const line of diff.split("\n")) {
		writeLine(line);
	}

	onSnapshot({
		title: "Codemode 沙箱执行审计、持久化 store 与工作区 Diff",
		calls: [
			"第 1 次执行：read(src/api.ts):ok, read(src/auth.ts):ok, read(src/config.ts):ok, read(.env):error",
			"第 2 次执行：edit(src/config.ts):ok",
		],
		store: {
			audit: {
				scanned: 3,
				todos: [
					{ path: "src/api.ts", line: "// TODO: 增加超时重试" },
					{ path: "src/config.ts", line: "port: 3000, // TODO: 生产环境改为 8080" },
				],
				envBlocked: '工具被守卫拦截：禁止访问敏感配置文件 ".env"。',
			},
			fixed: ["src/config.ts"],
		},
		diff,
	});
}
