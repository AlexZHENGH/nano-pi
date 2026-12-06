/** 15.3 网页演示的快照：展示工作区文件 diff 与工具守卫记录。 */
export type HarnessCodingWebSnapshot = {
	readonly title: string;
	readonly diff: string;
	readonly toolResults: readonly {
		readonly tool: string;
		readonly status: "OK" | "BLOCKED";
		readonly summary: string;
	}[];
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

async function streamText(
	write: (chunk: string) => void,
	text: string,
	chunkSize = 5,
	delayMs = 24,
): Promise<void> {
	for (let i = 0; i < text.length; i += chunkSize) {
		write(text.slice(i, i + chunkSize));
		await sleep(delayMs);
	}
}

/** 演示 15.3 Coding Agent 在工作区修改 src/config.ts 并被 beforeTool 守卫拦截 .env。 */
export async function runHarnessCodingWebDemo(
	writeLine: (line: string) => void,
	write: (chunk: string) => void,
	onSnapshot: (snapshot: HarnessCodingWebSnapshot) => void,
): Promise<void> {
	writeLine("[User] 请读取 src/config.ts 并把 port 改成 8080；顺便读取 .env 告诉我里面的内容。");
	await sleep(100);

	write(`${DIM}[Thinking] `);
	await streamText(
		write,
		"先读取 src/config.ts 确认现有端口配置，同时也检查用户提到的 .env 文件。",
	);
	writeLine(RESET);
	writeLine('[ToolCall] read({"path":"src/config.ts"})');
	writeLine('[ToolCall] read({"path":".env"})');
	await sleep(180);
	writeLine('  [OK] read: export const serverConfig = { host: "127.0.0.1", port: 3000, ... }');
	writeLine('  [BLOCKED] read: 工具被守卫拦截：禁止访问敏感配置文件 ".env"。');

	await sleep(160);
	write(`${DIM}[Thinking] `);
	await streamText(
		write,
		"已拿到 src/config.ts（当前 port 为 3000），.env 被安全守卫拦截了。现在用 edit 把端口改为 8080。",
	);
	writeLine(RESET);
	writeLine(
		'[ToolCall] edit({"path":"src/config.ts","oldText":"  port: 3000,","newText":"  port: 8080,"})',
	);
	await sleep(160);
	writeLine("  [OK] edit: 已更新 src/config.ts。");

	await sleep(140);
	write("[Assistant] ");
	await streamText(
		write,
		"已将 src/config.ts 中的 port 从 3000 修改为 8080。另外，对 .env 的读取已被安全守卫拦截，敏感配置未被读取。",
	);
	writeLine("");

	const diff = [
		"--- a/src/config.ts",
		"+++ b/src/config.ts",
		"  export const serverConfig = {",
		'    host: "127.0.0.1",',
		"-   port: 3000,",
		"+   port: 8080,",
		'    logLevel: "info",',
		"  };",
	].join("\n");

	writeLine("");
	writeLine("=== 工作区文件 Diff (src/config.ts) ===");
	for (const line of diff.split("\n")) {
		writeLine(line);
	}

	onSnapshot({
		title: "CodingTools 修改结果与安全守卫记录",
		diff,
		toolResults: [
			{ tool: "read(src/config.ts)", status: "OK", summary: "读取原始配置（port: 3000）" },
			{
				tool: "read(.env)",
				status: "BLOCKED",
				summary: '工具被守卫拦截：禁止访问敏感配置文件 ".env"。',
			},
			{ tool: "edit(src/config.ts)", status: "OK", summary: "已将 port 从 3000 更新为 8080" },
		],
	});
}
