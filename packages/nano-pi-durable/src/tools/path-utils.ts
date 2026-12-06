import { relative, resolve } from "node:path";

/** 将相对或绝对路径解析为工作区内的规范路径，阻止 `..` 目录逃逸。 */
export function resolveWorkspacePath(cwd: string, targetPath: string): string {
	const root = resolve(cwd);
	const full = resolve(root, targetPath);
	const rel = relative(root, full);
	if (rel.startsWith("..") || rel.includes("../") || full === "") {
		throw new Error(`路径 "${targetPath}" 超出工作区根目录 "${root}"。`);
	}
	return full;
}
