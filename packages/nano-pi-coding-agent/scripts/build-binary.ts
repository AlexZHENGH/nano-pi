import {
	// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后将用到 execFileSync，完成后删除这一行
	execFileSync,
	spawnSync,
} from "node:child_process";
// biome-ignore lint/correctness/noUnusedImports: 完成 TODO 后将用到 existsSync 与 mkdirSync，完成后删除这一行
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(scriptsDir, "..");

/** `buildBinary()` 的输入配置。 */
export type BuildBinaryOptions = {
	/** 入口 TS 文件路径（默认 `packages/nano-pi-coding-agent/src/cli.ts`）。 */
	entryFile?: string;
	/** 输出可执行文件路径（默认 `packages/nano-pi-coding-agent/dist/nano-pi`）。 */
	outFile?: string;
	/** 注入到二进制中的版本号（默认读取 `package.json` 的 `version`）。 */
	version?: string;
};

/** `buildBinary()` 的结构化输出结果。 */
export type BuildBinaryResult = {
	outFile: string;
	version: string;
	args: string[];
};

/** 从 `packages/nano-pi-coding-agent/package.json` 读取当前版本号。 */
export function readPackageVersion(): string {
	const raw = readFileSync(join(packageDir, "package.json"), "utf8");
	const parsed = JSON.parse(raw) as { version?: string };
	return parsed.version ?? "0.0.0";
}

/** 检测当前环境是否已安装 `bun` 可执行程序。 */
export function isBunAvailable(): boolean {
	const result = spawnSync("bun", ["--version"], { stdio: "ignore" });
	return result.status === 0;
}

/**
 * 拼装 `bun build --compile` 参数列表（对齐官方 `pi` 的二进制打包安全选项）：
 * - `--compile`：将入口与全部 `workspace:*` 内部包内联为单个独立原生可执行文件；
 * - `--no-compile-autoload-bunfig`：禁止运行时自动加载目标仓库的 `bunfig.toml`；
 * - `--no-compile-autoload-dotenv`：禁止运行时擅自读取用户项目目录的 `.env` 污染配置；
 * - `--define __NANO_PI_VERSION__=<jsonString>`：在编译期静态内联版本号；
 * - `entryFile` 与 `--outfile <outFile>`。
 */
export function buildBunCompileArgs(options: {
	entryFile: string;
	outFile: string;
	version: string;
}): string[] {
	// TODO: 按上述顺序拼装 bun build --compile 参数数组
	void options;
	throw new Error("TODO: 尚未实现 buildBunCompileArgs()");
}

/**
 * 调用 `bun build --compile` 将 `nano-pi` CLI 编译为单文件原生可执行程序。
 */
export function buildBinary(options: BuildBinaryOptions = {}): BuildBinaryResult {
	const entryFile = resolve(options.entryFile ?? join(packageDir, "src/cli.ts"));
	const outFile = resolve(options.outFile ?? join(packageDir, "dist/nano-pi"));
	const version = options.version ?? readPackageVersion();
	// 1. 先检查 isBunAvailable()，未安装 bun 时抛出带安装提示的清晰错误；
	// 2. 用 mkdirSync(dirname(outFile), { recursive: true }) 确保输出目录存在；
	// 3. 调用 buildBunCompileArgs({ entryFile, outFile, version }) 得到参数数组，
	//    用 execFileSync("bun", args, { cwd: packageDir, stdio: "inherit" }) 执行打包；
	// 4. 校验 existsSync(outFile) 为 true 后返回 { outFile, version, args }。
	// TODO: 实现单文件原生二进制构建与产物存在性校验
	void entryFile;
	void outFile;
	void version;
	throw new Error("TODO: 尚未实现 buildBinary()");
}

const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
	const result = buildBinary();
	console.log(`已生成独立 CLI 二进制：${result.outFile}（v${result.version}）`);
}
