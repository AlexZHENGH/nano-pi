import { defineDoc } from "../documents.ts";

/**
 * 持久化在对话中的 Agent 配置快照。
 *
 * 与官方差异：省略了 `thinkingLevel`、`extensions` 过滤器、`modelTools` 与 `maxTurns` 等多维开关，
 * 聚焦单模型对话所需的 `provider`、`modelId` 与 `systemPrompt`。
 */
export type AgentState = {
	readonly provider: string;
	readonly modelId: string;
	readonly systemPrompt: string;
};

/** 对话级 Agent 配置文档（`pi.agent`），支持分叉时按历史提交点继承。 */
export const AgentDoc = defineDoc<AgentState>("pi.agent", {
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({
		provider: "openai",
		modelId: "gpt-4o-mini",
		systemPrompt: "",
	}),
});
