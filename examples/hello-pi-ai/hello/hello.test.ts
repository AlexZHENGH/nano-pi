import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** 和 pnpm dev 一样用 Node 运行入口，读取标准输出。 */
function readGreeting(): string {
	const entry = fileURLToPath(new URL("./main.ts", import.meta.url));
	return execFileSync(process.execPath, [entry], {
		encoding: "utf8",
	}).trimEnd();
}

it("能在 Node 中运行 TypeScript 入口并输出问候语", () => {
	expect(readGreeting()).toMatch(/^你好，/);
});

it.skip("入口打印新的问候语", () => {
	expect(readGreeting()).toBe("你好，nano-pi！");
});
