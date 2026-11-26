import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const extensions = ["js", "jsx", "ts", "tsx", "mjs", "mts", "cjs", "cts"];

/** 用 Git 的暂存内容运行 Biome，避免部分暂存时误检工作区版本。 */
function main(): void {
	const entries = execFileSync(
		"git",
		[
			"diff",
			"--cached",
			"--raw",
			"--no-abbrev",
			"--no-renames",
			"--diff-filter=AMT",
			"-z",
			"--",
			...extensions.map((extension) => `*.${extension}`),
		],
		{ cwd: root, encoding: "utf8" },
	).split("\0");
	if (!entries[0]) return;

	const scratch = mkdtempSync(join(tmpdir(), "nano-pi-staged-"));
	try {
		const files: string[] = [];
		for (let index = 0; index < entries.length - 1; index += 2) {
			const [, mode, , blob] = entries[index].split(" ");
			// 只检查普通文件，跳过符号链接和子模块。
			if (!mode.startsWith("100")) continue;

			const file = entries[index + 1];
			const destination = join(scratch, file);
			mkdirSync(dirname(destination), { recursive: true });
			writeFileSync(destination, execFileSync("git", ["cat-file", "blob", blob], { cwd: root }));
			files.push(`./${file}`);
		}
		if (files.length === 0) return;

		// 保留仓库相对路径，让 examples/ 下的行宽规则照常生效。
		const config = execFileSync("git", ["cat-file", "blob", ":biome.json"], { cwd: root });
		writeFileSync(join(scratch, "biome.json"), config);
		const biome = fileURLToPath(import.meta.resolve("@biomejs/biome/bin/biome"));
		const result = spawnSync(process.execPath, [biome, "check", "--vcs-enabled=false", ...files], {
			cwd: scratch,
			stdio: "inherit",
		});
		if (result.error) throw result.error;
		if (result.status !== 0) {
			console.error("可运行 pnpm check:fix 修复源码，再重新暂存。");
			process.exitCode = result.status ?? 1;
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

main();
