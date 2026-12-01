import {
	type AssistantMessage,
	type ChatApi,
	type Context,
	createAssistantMessageEventStream,
	createModels,
	createProvider,
	type Model,
} from "nano-pi-ai";
import { expect, it } from "vitest";

const context: Context = {
	messages: [
		{
			role: "user",
			content: "你好",
			timestamp: 1_760_000_000_000,
		},
	],
};

/** 构造一条最小助手消息，用于内存假适配器的返回值。 */
function makeReply(model: Model, text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: model.api,
		provider: model.provider,
		model: model.id,
		stopReason: "stop",
		timestamp: 1_760_000_001_000,
	};
}

/** 构造只记录收到的模型与密钥的假适配器，避免测试发真实网络请求。 */
function createRecordingApi(label: string) {
	const calls: { modelId: string; apiKey: string | undefined }[] = [];
	const api: ChatApi = {
		stream(model, _context, options) {
			calls.push({ modelId: model.id, apiKey: options.apiKey });
			const stream = createAssistantMessageEventStream();
			const message = makeReply(model, `${label}:${model.id}`);
			stream.push({ type: "done", reason: "stop", message });
			stream.end();
			return stream;
		},
	};
	return { api, calls };
}

it("登记多个 provider 后，可查询模型并按 model.provider 路由与解析鉴权", async () => {
	const alphaModel: Model = {
		id: "alpha-1",
		api: "openai-completions",
		provider: "alpha",
		baseUrl: "https://alpha.example/v1",
	};
	const betaModel: Model = {
		id: "beta-1",
		api: "openai-completions",
		provider: "beta",
		baseUrl: "https://beta.example/v1",
	};

	const alphaApi = createRecordingApi("alpha");
	const betaApi = createRecordingApi("beta");

	const models = createModels();
	models.setProvider(
		createProvider({
			id: "alpha",
			models: [alphaModel],
			api: alphaApi.api,
			auth: {
				apiKey: {
					name: "ALPHA_API_KEY",
					resolve: async () => ({ auth: { apiKey: "alpha-secret" } }),
				},
			},
		}),
	);
	models.setProvider(
		createProvider({
			id: "beta",
			models: [betaModel],
			api: betaApi.api,
			auth: {
				apiKey: {
					name: "BETA_API_KEY",
					resolve: async () => ({ auth: { apiKey: "beta-secret" } }),
				},
			},
		}),
	);

	expect(models.getProviders().map((p) => p.id)).toEqual(["alpha", "beta"]);
	expect(models.getProvider("alpha")?.name).toBe("alpha");
	expect(models.getModels().map((m) => m.id)).toEqual(["alpha-1", "beta-1"]);
	expect(models.getModels("beta")).toEqual([betaModel]);
	expect(models.getModel("beta", "beta-1")).toEqual(betaModel);
	expect(models.getModel("beta", "missing")).toBeUndefined();

	const reply = await models.complete(betaModel, context);
	expect(reply.content).toEqual([{ type: "text", text: "beta:beta-1" }]);
	expect(alphaApi.calls).toEqual([]);
	expect(betaApi.calls).toEqual([{ modelId: "beta-1", apiKey: "beta-secret" }]);

	// 显式传入 options.apiKey 时应覆盖 provider.auth 解析出的密钥。
	await models.complete(alphaModel, context, { apiKey: "override-key" });
	expect(alphaApi.calls).toEqual([
		{ modelId: "alpha-1", apiKey: "override-key" },
	]);
});

it("使用相同 ID 再次 setProvider 会替换原有 provider", async () => {
	const v1Model: Model = {
		id: "m1",
		api: "openai-completions",
		provider: "demo",
		baseUrl: "https://v1.example/v1",
	};
	const v2Model: Model = {
		id: "m2",
		api: "openai-completions",
		provider: "demo",
		baseUrl: "https://v2.example/v1",
	};

	const v1Api = createRecordingApi("v1");
	const v2Api = createRecordingApi("v2");

	const models = createModels();
	models.setProvider(
		createProvider({
			id: "demo",
			models: [v1Model],
			api: v1Api.api,
			auth: {
				apiKey: {
					name: "DEMO_KEY",
					resolve: async () => ({ auth: { apiKey: "k1" } }),
				},
			},
		}),
	);
	models.setProvider(
		createProvider({
			id: "demo",
			models: [v2Model],
			api: v2Api.api,
			auth: {
				apiKey: {
					name: "DEMO_KEY",
					resolve: async () => ({ auth: { apiKey: "k2" } }),
				},
			},
		}),
	);

	expect(models.getProviders()).toHaveLength(1);
	expect(models.getModels("demo")).toEqual([v2Model]);

	const reply = await models.complete(v2Model, context);
	expect(reply.content).toEqual([{ type: "text", text: "v2:m2" }]);
	expect(v1Api.calls).toEqual([]);
	expect(v2Api.calls).toEqual([{ modelId: "m2", apiKey: "k2" }]);
});

it("支持按 model.api 映射分发，并在缺少 provider 或密钥时报错", async () => {
	const model: Model = {
		id: "mapped-1",
		api: "openai-completions",
		provider: "mapped",
		baseUrl: "https://mapped.example/v1",
	};
	const mappedApi = createRecordingApi("mapped");

	const models = createModels();
	models.setProvider(
		createProvider({
			id: "mapped",
			models: [model],
			api: { "openai-completions": mappedApi.api },
			auth: {
				apiKey: {
					name: "MAPPED_KEY",
					resolve: async () => ({ auth: { apiKey: "mapped-secret" } }),
				},
			},
		}),
	);

	const reply = await models.complete(model, context);
	expect(reply.content).toEqual([{ type: "text", text: "mapped:mapped-1" }]);

	// 未登记的 provider 应返回 stopReason: "error" 并包含缺失的 provider ID。
	const unknownModel: Model = { ...model, provider: "unknown" };
	const unknownReply = await models.complete(unknownModel, context);
	expect(unknownReply.stopReason).toBe("error");
	expect(unknownReply.errorMessage).toContain("unknown");

	// provider 存在但 auth.resolve() 返回 undefined 时应返回错误消息。
	const unconfiguredModel: Model = { ...model, provider: "empty-auth" };
	models.setProvider(
		createProvider({
			id: "empty-auth",
			models: [unconfiguredModel],
			api: mappedApi.api,
			auth: {
				apiKey: {
					name: "EMPTY_KEY",
					resolve: async () => undefined,
				},
			},
		}),
	);
	const unconfiguredReply = await models.complete(unconfiguredModel, context);
	expect(unconfiguredReply.stopReason).toBe("error");
	expect(unconfiguredReply.errorMessage).toContain("empty-auth");
});

it("createProvider 传入空的 api 映射时立即抛出错误", () => {
	expect(() =>
		createProvider({
			id: "broken",
			models: [],
			api: {},
			auth: {},
		}),
	).toThrow("broken");
});
