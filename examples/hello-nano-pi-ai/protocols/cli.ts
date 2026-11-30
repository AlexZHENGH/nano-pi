import {
	contentText,
	createModels,
	createProvider,
	type Model,
	ollamaChatApi,
	openAICompletionsApi,
	openAIResponsesApi,
} from "nano-pi-ai";

const deepseekApiKey = process.env.NANO_PI_DEEPSEEK_API_KEY?.trim();
const ollamaModelId = process.env.NANO_PI_OLLAMA_MODEL?.trim();
const ollamaBaseUrl =
	process.env.NANO_PI_OLLAMA_BASE_URL?.trim() || "http://localhost:11434";

const models = createModels();
const targets: { label: string; model: Model }[] = [];

if (deepseekApiKey) {
	const deepseekChat: Model<"openai-completions"> = {
		id: "deepseek-flash",
		api: "openai-completions",
		provider: "deepseek",
		baseUrl: "https://api.deepseek.com/v1",
	};
	const deepseekResponses: Model<"openai-responses"> = {
		id: "deepseek-flash",
		api: "openai-responses",
		provider: "deepseek",
		baseUrl: "https://api.deepseek.com/v1",
	};

	// 同一个 DeepSeek provider 同时挂两种协议适配器，由 model.api 决定走哪一条路径。
	models.setProvider(
		createProvider({
			id: "deepseek",
			models: [deepseekChat, deepseekResponses],
			api: {
				"openai-completions": openAICompletionsApi(),
				"openai-responses": openAIResponsesApi(),
			},
			auth: {
				apiKey: {
					name: "NANO_PI_DEEPSEEK_API_KEY",
					resolve: async () => ({ auth: { apiKey: deepseekApiKey } }),
				},
			},
		}),
	);

	targets.push(
		{ label: "DeepSeek (Chat Completions)", model: deepseekChat },
		{ label: "DeepSeek (Responses)", model: deepseekResponses },
	);
}

if (ollamaModelId) {
	const ollamaModel: Model<"ollama-chat"> = {
		id: ollamaModelId,
		api: "ollama-chat",
		provider: "ollama",
		baseUrl: ollamaBaseUrl,
	};

	// 本机 Ollama 无需密钥，resolve() 返回空 auth 对象表示已就绪。
	models.setProvider(
		createProvider({
			id: "ollama",
			models: [ollamaModel],
			api: ollamaChatApi(),
			auth: {
				apiKey: {
					name: "local-ollama",
					resolve: async () => ({ auth: {} }),
				},
			},
		}),
	);

	targets.push({ label: `Ollama (${ollamaModelId})`, model: ollamaModel });
}

if (targets.length === 0) {
	console.log(
		"请在根目录的 .env 中填写 NANO_PI_DEEPSEEK_API_KEY 或 NANO_PI_OLLAMA_MODEL，或运行 pnpm test:run 执行离线测试。",
	);
	process.exit(0);
}

const prompt = "说一个欧洲国家，和它最著名的景点。";
for (const { label, model } of targets) {
	console.log(`\n=== ${label} ===`);
	console.log(`[User] ${prompt}`);
	const reply = await models.complete(model, {
		messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
	});
	console.log(`[Assistant] ${contentText(reply.content)}`);
}
