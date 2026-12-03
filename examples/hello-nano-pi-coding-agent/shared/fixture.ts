import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 本地 Coding Agent 验收夹具：包含独立隔离的 `agentDir` 与带 bug 的项目目录 `cwd`。 */
export type BuggyMathWorkspace = {
	rootDir: string;
	agentDir: string;
	cwd: string;
	cleanup: () => void;
};

const AGENTS_MD = `# 项目约定

- 数学工具函数必须保持纯函数无副作用。
- 修改代码后必须运行 \`node --test\` 确认测试全部通过。
`;

// 刻意埋入上界 bug：当 value > max 时错误返回了 min 而非 max。
const BUGGY_MATH_JS = `export function clamp(value, min, max) {
	if (value < min) return min;
	if (value > max) return min;
	return value;
}
`;

const MATH_TEST_JS = `import assert from "node:assert/strict";
import test from "node:test";
import { clamp } from "./math.js";

test("clamp 限制下界、中间值与上界", () => {
	assert.equal(clamp(-5, 0, 10), 0);
	assert.equal(clamp(5, 0, 10), 5);
	assert.equal(clamp(15, 0, 10), 10);
});
`;

/** 创建一个临时隔离工作区，内含 `AGENTS.md`、带 bug 的 `math.js` 与 `math.test.js`。 */
export function createBuggyMathWorkspace(): BuggyMathWorkspace {
	const rootDir = mkdtempSync(join(tmpdir(), "nano-pi-self-coding-"));
	const agentDir = join(rootDir, "agent");
	const cwd = join(rootDir, "project");

	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(cwd, ".pi"), { recursive: true });

	writeFileSync(join(cwd, "AGENTS.md"), AGENTS_MD, "utf8");
	writeFileSync(join(cwd, "math.js"), BUGGY_MATH_JS, "utf8");
	writeFileSync(join(cwd, "math.test.js"), MATH_TEST_JS, "utf8");

	return {
		rootDir,
		agentDir,
		cwd,
		cleanup: () => {
			rmSync(rootDir, { recursive: true, force: true });
		},
	};
}

/** 逐行生成简洁的修改前后 diff，便于终端直观观察 `edit` 工具对文件的改动。 */
export function formatFileDiff(
	fileName: string,
	before: string,
	after: string,
): string {
	const oldLines = before.split("\n");
	const newLines = after.split("\n");
	const maxLen = Math.max(oldLines.length, newLines.length);
	const out: string[] = [`--- a/${fileName}`, `+++ b/${fileName}`];

	for (let i = 0; i < maxLen; i++) {
		const a = oldLines[i];
		const b = newLines[i];
		if (a === b) {
			if (a !== undefined) out.push(`  ${a}`);
		} else {
			if (a !== undefined) out.push(`- ${a}`);
			if (b !== undefined) out.push(`+ ${b}`);
		}
	}
	return out.join("\n");
}
