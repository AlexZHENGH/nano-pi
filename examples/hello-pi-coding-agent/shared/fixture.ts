import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 临时示例项目夹具：包含全局配置目录 `agentDir` 与带 bug 的项目目录 `cwd`。 */
export type BuggyMathWorkspace = {
	rootDir: string;
	agentDir: string;
	cwd: string;
	/** 对比初始内存快照与当前磁盘文件，生成人类可读的变更摘要（在 `cleanup()` 前调用）。 */
	formatFileDiff: () => string;
	cleanup: () => void;
};

/** 递归读取工作区文本文件快照，跳过 `.pi` 与 `.git` 目录。 */
function snapshotWorkspaceFiles(
	root: string,
	prefix = "",
): Map<string, string> {
	const files = new Map<string, string>();
	for (const entry of readdirSync(join(root, prefix), {
		withFileTypes: true,
	})) {
		if (entry.name === ".pi" || entry.name === ".git") continue;
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			for (const [k, v] of snapshotWorkspaceFiles(root, rel)) {
				files.set(k, v);
			}
		} else if (entry.isFile()) {
			files.set(rel, readFileSync(join(root, rel), "utf8"));
		}
	}
	return files;
}

/** 对两份文本做轻量的逐行 diff，标出发生变化的行（`- 旧行` / `+ 新行`）。 */
function diffFileContent(before: string, after: string): string[] {
	const oldLines = before.split("\n");
	const newLines = after.split("\n");
	const maxLen = Math.max(oldLines.length, newLines.length);
	const out: string[] = [];
	for (let i = 0; i < maxLen; i += 1) {
		const a = oldLines[i];
		const b = newLines[i];
		if (a === b) continue;
		if (a !== undefined) out.push(`  - L${i + 1}: ${a}`);
		if (b !== undefined) out.push(`  + L${i + 1}: ${b}`);
	}
	return out;
}

/**
 * 在系统临时目录中创建一个隔离的 2 文件 Node ESM 示例项目（零外部依赖）：
 * - `agentDir/settings.json`：全局配置，默认 `defaultThinkingLevel: "low"`；
 * - `cwd/.pi/settings.json`：项目配置，覆盖为 `defaultThinkingLevel: "medium"`；
 * - `cwd/AGENTS.md`：项目约定，会被 `DefaultResourceLoader` 自动注入系统提示词；
 * - `cwd/math.js` 与 `cwd/math.test.js`：`clamp()` 故意写反了边界返回值，供 Agent 修复并用 `node --test` 验证。
 */
export function createBuggyMathWorkspace(): BuggyMathWorkspace {
	const rootDir = mkdtempSync(join(tmpdir(), "nano-pi-coding-"));
	const agentDir = join(rootDir, "agent");
	const cwd = join(rootDir, "project");

	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(cwd, ".pi"), { recursive: true });

	// 全局配置：默认思考等级为 low。
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ defaultThinkingLevel: "low" }, null, 2),
		"utf8",
	);

	// 项目配置：覆盖全局配置为 medium。
	writeFileSync(
		join(cwd, ".pi", "settings.json"),
		JSON.stringify({ defaultThinkingLevel: "medium" }, null, 2),
		"utf8",
	);

	// 项目级 AGENTS.md：自动拼入系统提示词。
	writeFileSync(
		join(cwd, "AGENTS.md"),
		"# 项目约定\n\n- 数学工具函数必须保持纯函数无副作用。\n- 修改代码后必须运行 `node --test` 确认测试全部通过。\n",
		"utf8",
	);

	// 带 bug 的 math.js：min 与 max 边界返回值写反了。
	writeFileSync(
		join(cwd, "math.js"),
		`export function clamp(value, min, max) {
	if (value < min) return max;
	if (value > max) return min;
	return value;
}
`,
		"utf8",
	);

	// 使用 Node 内置 node:test 编写的单元测试。
	writeFileSync(
		join(cwd, "math.test.js"),
		`import assert from "node:assert/strict";
import test from "node:test";
import { clamp } from "./math.js";

test("clamp 正确钳位上下界与中间值", () => {
	assert.equal(clamp(-5, 0, 10), 0);
	assert.equal(clamp(15, 0, 10), 10);
	assert.equal(clamp(5, 0, 10), 5);
});
`,
		"utf8",
	);

	// 拍下任务开始前的初始文件快照，不依赖 git，也不受 Agent 内部 git 操作影响。
	const initialSnapshot = snapshotWorkspaceFiles(cwd);

	const formatFileDiff = (): string => {
		const finalSnapshot = snapshotWorkspaceFiles(cwd);
		const allPaths = Array.from(
			new Set([...initialSnapshot.keys(), ...finalSnapshot.keys()]),
		).sort();
		const sections: string[] = [];

		for (const filePath of allPaths) {
			const before = initialSnapshot.get(filePath);
			const after = finalSnapshot.get(filePath);
			if (before === after) continue;
			if (before === undefined) {
				sections.push(`[新增] ${filePath}`);
			} else if (after === undefined) {
				sections.push(`[删除] ${filePath}`);
			} else {
				sections.push(
					`[修改] ${filePath}\n${diffFileContent(before, after).join("\n")}`,
				);
			}
		}

		return sections.length > 0 ? sections.join("\n") : "（无文件变更）";
	};

	return {
		rootDir,
		agentDir,
		cwd,
		formatFileDiff,
		cleanup: () => {
			rmSync(rootDir, { recursive: true, force: true });
		},
	};
}
