import {
	type CodemodeCall,
	CodemodeSandbox,
	renderDeclarations,
} from "@earendil-works/pi-codemode";
import { obj, str } from "nano-pi-schema";
import { defineDoc } from "../documents.ts";
import { defineExtension, defineTool, section } from "../harness/define.ts";
import type { Extension, Registry } from "../harness/types.ts";
import {
	applyCodemodeStoreWrites,
	bridgeToolsForCodemode,
	type CodemodeStoreData,
} from "./bridge.ts";

/**
 * 对话作用域的 Codemode 持久化键值存储文档。
 *
 * 启用 `history: "rewindable"` 与 `fork: "asOf"`：
 * - 脚本中 `store(key, value)` 写入的数据只有在脚本成功结束时才会原子落盘；
 * - 对话分叉后，子对话按分叉点继承父对话当时的 `store` 状态，互不污染。
 */
export const CodemodeStoreDoc = defineDoc<CodemodeStoreData>("pi.codemode.store", {
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({}),
});

/** `createCodemodeExtension()` 的配置选项。 */
export type CodemodeExtensionOptions = {
	/** 单次脚本执行的超时时间（毫秒），默认 30 秒。 */
	readonly timeoutMs?: number;
	/** 可选的嵌套调用审计回调，便于外部观察沙箱内部发出了哪些工具调用。 */
	readonly onExecution?: (summary: {
		readonly ok: boolean;
		readonly calls: readonly CodemodeCall[];
		readonly outputText: string;
	}) => void;
};

/** `codemode` 工具的参数 Schema，通过 `defineTool()` 自动将 `args.code` 推导为 `string`。 */
const codemodeSchema = obj({
	code: str({ description: "要执行的异步 JavaScript 函数体（支持顶层 await 与 return）。" }),
});

/** 从 `Registry` 当前快照构造供 `renderDeclarations()` 渲染 TypeScript 签名的声明输入。 */
function buildDeclaredTools(registry: Registry) {
	return registry
		.snapshot()
		.tools()
		.map(({ tool }) => tool)
		.filter((tool) => tool.name !== "codemode")
		.map((tool) => ({
			name: tool.name,
			description: tool.description,
			inputSchema: tool.parameters as unknown as { [key: string]: unknown },
			execute: () => undefined,
		}));
}

/** 将 `CodemodeSandbox` 的执行结果格式化为返回给模型的紧凑文本。 */
function formatCodemodeOutput(
	ok: boolean,
	outputItems: readonly { type: string; text?: string }[],
	value: unknown,
	errorText: string | undefined,
	calls: readonly CodemodeCall[],
): string {
	const lines: string[] = [];
	for (const item of outputItems) {
		if (item.type === "text" && typeof item.text === "string") {
			lines.push(item.text);
		}
	}
	if (ok && value !== undefined) {
		lines.push(`返回值：${JSON.stringify(value)}`);
	}
	if (!ok && errorText) {
		lines.push(`脚本执行失败：${errorText}`);
	}
	if (calls.length > 0) {
		const callSummary = calls.map((c) => `${c.name}(${c.status})`).join(", ");
		lines.push(`嵌套调用：${callSummary}`);
	}
	return lines.join("\n").trim() || "(脚本无输出)";
}

/**
 * 创建基于 `@earendil-works/pi-codemode` 的 QuickJS WASM 沙箱扩展。
 *
 * - 用声明式 `defineExtension` + `section("codemode", ...)` + `defineTool({ parameters: codemodeSchema })` 装配；
 * - 嵌套 `tools.<name>(args)` 调用强制穿过宿主的 `ToolTask` 参数校验与 `beforeTool` 守卫链；
 * - 仅在脚本成功结束时将 `storeWrites` 原子写入 `CodemodeStoreDoc`。
 */
export function createCodemodeExtension(
	registry: Registry,
	options: CodemodeExtensionOptions = {},
): Extension {
	const timeoutMs = options.timeoutMs ?? 30_000;

	return defineExtension({
		name: "codemode",
		sections: [
			section("codemode", () => {
				const declarations = renderDeclarations({ tools: buildDeclaredTools(registry) });
				return [
					"你可以使用 `codemode` 工具在 QuickJS 沙箱中执行一段异步 JavaScript 脚本，一次性编排多个工具调用，避免中间文件内容撑大上下文。",
					"可用辅助函数：`tools.<name>(args)`、`text(str)`、`store(key, value)`、`load(key)`、`return value`。",
					"```ts",
					declarations,
					"```",
				].join("\n");
			}),
		],
		tools: [
			defineTool({
				name: "codemode",
				description:
					"在 QuickJS WASM 沙箱中执行一段异步 JavaScript 脚本，批量调用已注册的 `tools.*` 并可用 `store`/`load` 持久化中间结果。",
				parameters: codemodeSchema,
				async execute(args, api, signal) {
					const initialStore = await api.session.commit((tx) =>
						tx.doc(CodemodeStoreDoc, api.conversationId),
					);
					const bridgedTools = bridgeToolsForCodemode(
						api.registry,
						api.session,
						api.conversationId,
					);

					const sandbox = new CodemodeSandbox({
						timeoutMs,
						tools: bridgedTools,
					});

					try {
						const result = await sandbox.execute(args.code, {
							signal,
							store: initialStore,
						});

						if (result.ok) {
							const hasWrites =
								Object.keys(result.storeWrites.set).length > 0 ||
								result.storeWrites.delete.length > 0;
							if (hasWrites) {
								await api.session.commit((tx) => {
									const current = tx.doc(CodemodeStoreDoc, api.conversationId);
									const next = applyCodemodeStoreWrites(current, result.storeWrites);
									tx.setDoc(CodemodeStoreDoc, next, api.conversationId);
								});
							}
							const outputText = formatCodemodeOutput(
								true,
								result.output,
								result.value,
								undefined,
								result.calls,
							);
							options.onExecution?.({ ok: true, calls: result.calls, outputText });
							return { output: outputText };
						}

						const outputText = formatCodemodeOutput(
							false,
							result.output,
							undefined,
							result.error.message,
							result.calls,
						);
						options.onExecution?.({ ok: false, calls: result.calls, outputText });
						throw new Error(outputText);
					} finally {
						await sandbox.close();
					}
				},
			}),
		],
	});
}
