#!/usr/bin/env node
import { main } from "./main.ts";

// 纯 CLI 入口文件（对齐官方 pi 的 cli.ts / main.ts 拆分）：
// 既可由 Node 直接运行，也可直接作为 `bun build --compile` 的入口点，
// 避免在 Bun `$bunfs` 虚拟路径下用 `import.meta.url === argv[1]` 判定失效。
main(process.argv.slice(2)).catch((error) => {
	const message = error instanceof Error ? error.message : String(error);
	process.stderr.write(`nano-pi 错误：${message}\n`);
	process.exitCode = 1;
});
