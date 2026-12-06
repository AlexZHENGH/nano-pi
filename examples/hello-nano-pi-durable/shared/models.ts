import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type AssistantMessage,
	type ChatApi,
	type Context,
	createAssistantMessageEventStream,
	createErrorAssistantMessage,
	createModels,
	createProvider,
	type Model,
	type Models,
	openAICompletionsApi,
	type ToolCall,
} from "nano-pi-ai";

/** 单轮脚本化模型回复的定义：支持思考过程、文本回复与工具调用。 */
export type ScriptedTurn = {
	readonly thinking?: string;
	readonly text?: string;
	readonly toolCalls?: readonly ToolCall[];
	/** 每个字符块的流式延迟（毫秒），默认 15ms。 */
	readonly chunkDelayMs?: number;
};

/** 构造模型运行时返回的结果。 */
export type DurableModelBundle = {
	readonly models: Models;
	readonly modelRef: { readonly provider: string; readonly modelId: string };
	readonly mode: "scripted" | "live";
};

/** 把字符串按固定长度切分为多个分片，便于模拟真实流式输出。 */
function splitChunks(text: string, size = 4): string[] {
	const chunks: string[] = [];
	for (let i = 0; i < text.length; i += size) {
		chunks.push(text.slice(i, i + size));
	}
	return chunks;
}

/** 支持 AbortSignal 的轻量等待。 */
function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
	if (ms <= 0) {
		signal?.throwIfAborted();
		return Promise.resolve();
	}
	return new Promise((resolvePromise, reject) => {
		if (signal?.aborted) {
			reject(signal.reason ?? new Error("aborted"));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolvePromise();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason ?? new Error("aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * 基于 `nano-pi-ai` 的 `createProvider()` 创建离线脚本化模拟模型。
 *
 * 完整推送 `thinking_start/delta/end`、`text_start/delta/end` 与 `toolcall_start/delta/end` 事件，
 * 并在收到 `AbortSignal` 时立即收敛为 `aborted` 终态。
 */
export function createScriptedModels(
	turns:
		| readonly ScriptedTurn[]
		| ((context: Context, callIndex: number) => ScriptedTurn),
	options: { readonly defaultChunkDelayMs?: number } = {},
): DurableModelBundle {
	let callIndex = 0;
	const defaultDelay = options.defaultChunkDelayMs ?? 15;

	const scriptedModel: Model<"openai-completions"> = {
		id: "scripted-coder",
		api: "openai-completions",
		provider: "scripted",
		baseUrl: "http://scripted.local",
	};

	const api: ChatApi = {
		stream(model, context, streamOptions) {
			const eventStream = createAssistantMessageEventStream();
			const index = callIndex;
			callIndex += 1;

			void (async () => {
				try {
					const turn =
						typeof turns === "function"
							? turns(context, index)
							: (turns[index] ?? { text: "已完成全部步骤。" });
					const delay = turn.chunkDelayMs ?? defaultDelay;

					const partial: AssistantMessage = {
						role: "assistant",
						content: [],
						api: model.api,
						provider: model.provider,
						model: model.id,
						stopReason:
							turn.toolCalls && turn.toolCalls.length > 0 ? "toolUse" : "stop",
						timestamp: Date.now(),
					};
					eventStream.push({ type: "start", partial });

					if (turn.thinking) {
						const thinkingIndex = partial.content.length;
						const block = { type: "thinking" as const, thinking: "" };
						partial.content.push(block);
						eventStream.push({
							type: "thinking_start",
							contentIndex: thinkingIndex,
							partial,
						});
						for (const piece of splitChunks(turn.thinking, 6)) {
							await sleepWithSignal(delay, streamOptions.signal);
							block.thinking += piece;
							eventStream.push({
								type: "thinking_delta",
								contentIndex: thinkingIndex,
								delta: piece,
								partial,
							});
						}
						eventStream.push({
							type: "thinking_end",
							contentIndex: thinkingIndex,
							content: block.thinking,
							partial,
						});
					}

					if (turn.text) {
						const textIndex = partial.content.length;
						const block = { type: "text" as const, text: "" };
						partial.content.push(block);
						eventStream.push({
							type: "text_start",
							contentIndex: textIndex,
							partial,
						});
						for (const piece of splitChunks(turn.text, 5)) {
							await sleepWithSignal(delay, streamOptions.signal);
							block.text += piece;
							eventStream.push({
								type: "text_delta",
								contentIndex: textIndex,
								delta: piece,
								partial,
							});
						}
						eventStream.push({
							type: "text_end",
							contentIndex: textIndex,
							content: block.text,
							partial,
						});
					}

					for (const call of turn.toolCalls ?? []) {
						await sleepWithSignal(delay, streamOptions.signal);
						const callIndexInContent = partial.content.length;
						partial.content.push(call);
						eventStream.push({
							type: "toolcall_start",
							contentIndex: callIndexInContent,
							partial,
						});
						eventStream.push({
							type: "toolcall_delta",
							contentIndex: callIndexInContent,
							delta: JSON.stringify(call.arguments),
							partial,
						});
						eventStream.push({
							type: "toolcall_end",
							contentIndex: callIndexInContent,
							toolCall: call,
							partial,
						});
					}

					const reason =
						partial.stopReason === "error" || partial.stopReason === "aborted"
							? "stop"
							: partial.stopReason;
					eventStream.push({ type: "done", reason, message: partial });
					eventStream.end();
				} catch (error) {
					const reason = streamOptions.signal?.aborted ? "aborted" : "error";
					const errMsg = createErrorAssistantMessage(model, error, reason);
					eventStream.push({ type: "error", reason, error: errMsg });
					eventStream.end();
				}
			})();

			return eventStream;
		},
	};

	const models = createModels();
	models.setProvider(
		createProvider({
			id: "scripted",
			models: [scriptedModel],
			api,
			auth: {
				apiKey: {
					name: "SCRIPTED_LOCAL",
					resolve: async () => ({ auth: {} }),
				},
			},
		}),
	);

	return {
		models,
		modelRef: { provider: scriptedModel.provider, modelId: scriptedModel.id },
		mode: "scripted",
	};
}

/** 读取仓库根目录 `.env` 文件中的键值对（不覆盖已存在的进程环境变量）。 */
function loadRootEnv(): Record<string, string> {
	const here = dirname(fileURLToPath(import.meta.url));
	const envPath = resolve(here, "../../../.env");
	const result: Record<string, string> = {};
	if (!existsSync(envPath)) return result;
	for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("=");
		if (eq === -1) continue;
		const key = trimmed.slice(0, eq).trim();
		const value = trimmed
			.slice(eq + 1)
			.trim()
			.replace(/^["']|["']$/g, "");
		result[key] = value;
	}
	return result;
}

/**
 * 在传入 `--live` 时读取根目录 `.env` 中的 OpenAI 兼容模型配置，否则回退到脚本化模型。
 */
export function resolveDurableModels(
	scriptedTurns:
		| readonly ScriptedTurn[]
		| ((context: Context, callIndex: number) => ScriptedTurn),
	options: {
		readonly live?: boolean;
		readonly defaultChunkDelayMs?: number;
	} = {},
): DurableModelBundle {
	if (!options.live) {
		return createScriptedModels(scriptedTurns, {
			defaultChunkDelayMs: options.defaultChunkDelayMs,
		});
	}

	const fileEnv = loadRootEnv();
	const baseUrl =
		process.env.NANO_PI_OPENAI_COMPAT_BASE_URL ??
		fileEnv.NANO_PI_OPENAI_COMPAT_BASE_URL;
	const modelId =
		process.env.NANO_PI_OPENAI_COMPAT_MODEL ??
		fileEnv.NANO_PI_OPENAI_COMPAT_MODEL;
	const apiKey =
		process.env.NANO_PI_OPENAI_COMPAT_API_KEY ??
		fileEnv.NANO_PI_OPENAI_COMPAT_API_KEY;

	if (!baseUrl || !modelId || !apiKey) {
		throw new Error(
			"使用 --live 需要在根目录 .env 中配置 NANO_PI_OPENAI_COMPAT_BASE_URL、NANO_PI_OPENAI_COMPAT_MODEL 与 NANO_PI_OPENAI_COMPAT_API_KEY。",
		);
	}

	const liveModel: Model<"openai-completions"> = {
		id: modelId,
		api: "openai-completions",
		provider: "openai-compat",
		baseUrl,
	};

	const models = createModels();
	models.setProvider(
		createProvider({
			id: "openai-compat",
			models: [liveModel],
			api: openAICompletionsApi(),
			auth: {
				apiKey: {
					name: "NANO_PI_OPENAI_COMPAT_API_KEY",
					resolve: async () => ({ auth: { apiKey } }),
				},
			},
		}),
	);

	return {
		models,
		modelRef: { provider: liveModel.provider, modelId: liveModel.id },
		mode: "live",
	};
}
