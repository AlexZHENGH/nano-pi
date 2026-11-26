import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createProcessor } from "@mdx-js/mdx";
import type { Nodes } from "mdast";
import remarkFrontmatter from "remark-frontmatter";

/** 保存围栏正文和开头的行号，供 Biome 诊断和写回使用。 */
type Fence = { language: "js" | "ts"; value: string; line: number };

/** 脚本只读取 Biome JSON 报告中定位和显示诊断所需的字段。 */
type BiomeDiagnostic = {
	category: string;
	description: string;
	severity: string;
	location?: { span?: [number, number] | null; sourceCode?: string | null } | null;
};

const root = fileURLToPath(new URL("../", import.meta.url));
const biome = fileURLToPath(import.meta.resolve("@biomejs/biome/bin/biome"));
const processor = createProcessor({ remarkPlugins: [remarkFrontmatter] });
const lineBreak = /\r\n|\r|\n/;
const trailingLineBreak = /(?:\r\n|\r|\n)$/;

/**
 * 用 MDX 语法树识别代码围栏，保留正文在原文件里的位置。
 * @param source 整份课文。
 * @param file 用于解析错误的文档路径。
 * @returns 按课文顺序排列的非空 JS 和 TS 围栏。
 */
function readFences(source: string, file: string): Fence[] {
	const fences: Fence[] = [];

	function visit(node: Nodes): void {
		if (node.type === "code" && node.position && node.value.trim()) {
			const lang = node.lang?.toLowerCase();
			if (lang === "js" || lang === "javascript" || lang === "ts" || lang === "typescript") {
				fences.push({
					language: lang === "js" || lang === "javascript" ? "js" : "ts",
					value: node.value,
					line: node.position.start.line,
				});
			}
		}
		if ("children" in node) node.children.forEach(visit);
	}

	visit(processor.parse({ value: source, path: file }));
	return fences;
}

/**
 * 在临时纯文本文件中运行 Biome，让它正常报告无法自动修复的诊断。
 * @param file 原 MDX 路径。
 * @param fence 要检查的围栏。
 * @param work 临时文件路径。
 * @param write 是否把安全修复和格式化应用到临时文件。
 * @returns 通过时返回临时文件里的正文，检查失败时返回 undefined。
 */
function checkFence(file: string, fence: Fence, work: string, write: boolean): string | undefined {
	writeFileSync(work, `${fence.value.split(lineBreak).join("\n")}\n`);
	const args = [
		biome,
		"check",
		`--config-path=${join(root, "biome.json")}`,
		"--assist-enabled=false",
		"--vcs-enabled=false",
		"--line-width=80",
		"--reporter=json",
	];
	if (write) args.push("--write");
	const result = spawnSync(process.execPath, [...args, work], {
		cwd: root,
		encoding: "utf8",
		maxBuffer: 8 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	if (!result.stdout.trim()) throw new Error(result.stderr.trim() || "Biome 没有生成检查报告");

	const { diagnostics } = JSON.parse(result.stdout) as { diagnostics: BiomeDiagnostic[] };
	for (const { category, description, severity, location } of diagnostics) {
		// Biome 用 UTF-8 字节偏移报告位置，文档行号从围栏下一行开始计数。
		const before = Buffer.from(location?.sourceCode ?? "")
			.subarray(0, location?.span?.[0] ?? 0)
			.toString();
		const line = fence.line + before.split(lineBreak).length;
		const message = category === "format" ? "代码格式需要调整，可运行 pnpm mdx:fix" : description;
		console.error(`${file}:${line} ${severity} ${category} ${message}`);
	}
	if (result.status !== 0 && diagnostics.length === 0) {
		throw new Error(result.stderr.trim() || "Biome 检查失败");
	}

	return result.status === 0
		? readFileSync(work, "utf8").replace(trailingLineBreak, "")
		: undefined;
}

/**
 * 只替换围栏正文，其他行沿用原文件的文本。
 * @param lines 带原换行符的文档行，按倒序应用各个围栏的变更。
 * @param fence 原围栏正文和行号。
 * @param value Biome 修复后的代码。
 */
function replaceFence(lines: string[], fence: Fence, value: string): void {
	const original = fence.value.split(lineBreak);
	const sample = original.findIndex((line) => line.trim());
	let sourceLine = lines[fence.line + sample].replace(trailingLineBreak, "");
	if (!sourceLine.endsWith(original[sample])) {
		// Markdown 以四列展开结构缩进中的 Tab，围栏可能只消耗其中几列。
		const leading = /^[\t >]*/.exec(sourceLine)?.[0] ?? "";
		let indentation = "";
		for (const char of leading) {
			indentation += char === "\t" ? " ".repeat(4 - (indentation.length % 4)) : char;
		}
		sourceLine = indentation + sourceLine.slice(leading.length);
	}
	if (!sourceLine.endsWith(original[sample])) {
		throw new Error(`第 ${fence.line} 行的围栏缩进无法安全写回`);
	}

	// 从正文一行取容器前缀，兼顾引用符号和列表的续行缩进。
	const prefix = sourceLine.slice(0, -original[sample].length);
	const newline = trailingLineBreak.exec(lines[fence.line - 1])?.[0] ?? "\n";
	const finalNewline = trailingLineBreak.exec(lines[fence.line + original.length - 1])?.[0] ?? "";
	const body = value
		.split(lineBreak)
		.map((line) => prefix + line)
		.join(newline);
	lines.splice(fence.line, original.length, body + finalNewline);
}

/**
 * 从 Git 读暂存文件，保留文件名和内容里的空白字符。
 * @param args 要执行的 Git 命令及参数。
 * @returns Git 输出的原始文本。
 */
function readGit(args: string[]): string {
	const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(result.stderr.trim() || "无法读取 Git 暂存区");
	return result.stdout;
}

/** 按命令模式检查课文；整批围栏通过后才写回待修复的文档。 */
function main(): void {
	const [, , mode, ...paths] = process.argv;
	if (mode !== "--check" && mode !== "--write") {
		throw new Error("请用 pnpm mdx:check 检查，或用 pnpm mdx:fix 修复");
	}

	const write = mode === "--write";
	const staged = paths[0] === "--staged";
	if (staged && (write || paths.length !== 1)) {
		throw new Error("请单独用 pnpm mdx:check --staged 检查暂存的课文");
	}

	let files = paths.length > 0 ? paths : globSync("docs/src/**/*.mdx", { cwd: root }).sort();
	if (staged) {
		files = readGit([
			"diff",
			"--cached",
			"--name-only",
			"-z",
			"--diff-filter=ACMRT",
			"--",
			":(top,glob)docs/src/**/*.mdx",
		])
			.split("\0")
			.filter(Boolean);
	}
	const pending = new Map<string, { original: string; updated: string }>();
	const scratch = mkdtempSync(join(tmpdir(), "nano-pi-mdx-"));
	let passed = true;
	let count = 0;
	try {
		for (const [path, file] of new Map(files.map((file) => [resolve(root, file), file]))) {
			const displayPath = relative(root, path);
			if (extname(path) !== ".mdx") throw new Error(`${displayPath} 需要是 .mdx 文件`);

			// 部分暂存时，检查这次提交真正包含的版本。
			const source = staged
				? readGit(["cat-file", "blob", `:${file}`])
				: readFileSync(path, "utf8");
			const fences = readFences(source, displayPath);
			const fixed = fences.map((fence) =>
				checkFence(displayPath, fence, join(scratch, `snippet.${fence.language}`), write),
			);
			count += fences.length;
			if (fixed.some((value) => value === undefined)) {
				passed = false;
				continue;
			}
			if (!write) continue;

			// 倒序处理正文，前面的行号仍对应原始文档。
			const lines = source.split(/(?<=\n)|(?<=\r)(?!\n)/);
			for (const [index, fence] of [...fences.entries()].reverse()) {
				const value = fixed[index];
				if (value !== undefined && value !== fence.value.split(lineBreak).join("\n")) {
					replaceFence(lines, fence, value);
				}
			}
			const updated = lines.join("");
			if (updated === source) continue;

			// 再解析一次，确认修复后的围栏仍在原来的位置关系中。
			const updatedFences = readFences(updated, displayPath);
			if (
				updatedFences.length !== fences.length ||
				updatedFences.some(
					(fence, index) =>
						fence.language !== fences[index].language ||
						fence.value.split(lineBreak).join("\n") !== fixed[index],
				)
			) {
				throw new Error(`${displayPath} 写回后无法保留代码围栏`);
			}
			pending.set(path, { original: source, updated });
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}

	if (!passed) {
		process.exitCode = 1;
		return;
	}
	// 确认读入后没有其他编辑，再应用这一批变更。
	for (const [path, { original }] of pending) {
		if (readFileSync(path, "utf8") !== original) {
			throw new Error(`${relative(root, path)} 在检查期间已更新，请重新运行`);
		}
	}
	for (const [path, { updated }] of pending) writeFileSync(path, updated);
	console.log(`已检查 ${count} 个 JS 和 TS 围栏${write ? `，更新了 ${pending.size} 份 MDX` : ""}`);
}

try {
	main();
} catch (error) {
	console.error(`无法检查 MDX 代码：${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
}
