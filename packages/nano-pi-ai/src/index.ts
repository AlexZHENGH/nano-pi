export { ollamaChatApi } from "./api/ollama-chat.ts";
export { openAICompletionsApi } from "./api/openai-completions.ts";
export { openAIResponsesApi } from "./api/openai-responses.ts";
export {
	BUILTIN_MODELS,
	type BuiltinModelForRef,
	type BuiltinModelId,
	type BuiltinModelRef,
	type BuiltinProvider,
	getBuiltinModel,
	getBuiltinModelByRef,
	getBuiltinModels,
} from "./catalog.ts";
export {
	type CreateProviderOptions,
	createModels,
	createProvider,
	type Models,
	type ModelsCompleteOptions,
	type Provider,
} from "./models.ts";
export type { ProviderModelCatalog } from "./providers/catalog-types.ts";
export type {
	Api,
	ApiKeyAuth,
	AssistantMessage,
	AssistantMessageEvent,
	AssistantMessageStream,
	AuthResult,
	ChatApi,
	CompleteOptions,
	Context,
	FetchFunction,
	Message,
	Model,
	ModelAuth,
	ProviderAuth,
	StopReason,
	TextContent,
	ThinkingContent,
	Tool,
	ToolCall,
	ToolResultMessage,
	UserMessage,
} from "./types.ts";
export {
	AssistantMessageEventStream,
	createAssistantMessageEventStream,
	createErrorAssistantMessage,
	EventStream,
} from "./utils/event-stream.ts";
export { parseNDJSON, parseSSE } from "./utils/stream-parse.ts";
export { contentText } from "./utils/text.ts";
export { validateToolCall } from "./utils/validation.ts";
