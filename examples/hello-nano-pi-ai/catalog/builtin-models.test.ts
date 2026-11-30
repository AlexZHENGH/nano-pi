import {
	type BuiltinModelId,
	type BuiltinModelRef,
	type BuiltinProvider,
	getBuiltinModel,
	getBuiltinModelByRef,
	getBuiltinModels,
	type Model,
} from "nano-pi-ai";
import { expect, expectTypeOf, it } from "vitest";

it.skip("getBuiltinModel 按服务商和模型 ID 返回带精确协议类型的模型", () => {
	const openaiModel = getBuiltinModel("openai", "gpt-5-mini");
	expect(openaiModel).toEqual({
		id: "gpt-5-mini",
		name: "GPT-5 Mini",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		contextWindow: 400000,
		maxTokens: 128000,
	});

	const deepseekModel = getBuiltinModel("deepseek", "deepseek-flash");
	expect(deepseekModel.api).toBe("openai-completions");
	expect(deepseekModel.provider).toBe("deepseek");

	// 补完 catalog.ts 的类型推导后，取消下面几行注释以通过 pnpm check 验证编译期类型约束：
	// expectTypeOf<BuiltinProvider>().toEqualTypeOf<"deepseek" | "openai">();
	// expectTypeOf<BuiltinModelId<"openai">>().toEqualTypeOf<
	// 	"gpt-4o-mini" | "gpt-5" | "gpt-5-mini"
	// >();
	// expectTypeOf(openaiModel).toExtend<Model<"openai-responses">>();
	// expectTypeOf(deepseekModel).toExtend<Model<"openai-completions">>();
	// // @ts-expect-error 不允许把 deepseek 的模型 ID 传给 openai
	// getBuiltinModel("openai", "deepseek-flash");
	void expectTypeOf;
	void ({} as BuiltinProvider | BuiltinModelId<"openai"> | Model);
});

it.skip("getBuiltinModels 返回指定服务商下的全部内置模型数组", () => {
	const openaiModels = getBuiltinModels("openai");
	expect(openaiModels.map((model) => model.id)).toEqual([
		"gpt-4o-mini",
		"gpt-5",
		"gpt-5-mini",
	]);

	const deepseekModels = getBuiltinModels("deepseek");
	expect(deepseekModels.map((model) => model.id)).toEqual([
		"deepseek-flash",
		"deepseek-reasoner",
	]);
});

it.skip("getBuiltinModelByRef 支持按 provider/modelId 引用字符串查找模型", () => {
	const model = getBuiltinModelByRef("openai/gpt-5-mini");
	expect(model.id).toBe("gpt-5-mini");
	expect(model.provider).toBe("openai");
	expect(model.api).toBe("openai-responses");

	const ds = getBuiltinModelByRef("deepseek/deepseek-reasoner");
	expect(ds.id).toBe("deepseek-reasoner");
	expect(ds.provider).toBe("deepseek");

	// 补完 BuiltinModelRef 后，取消下面几行注释验证模板字面量类型约束：
	// const validRef: BuiltinModelRef = "openai/gpt-5-mini";
	// expect(getBuiltinModelByRef(validRef).id).toBe("gpt-5-mini");
	// // @ts-expect-error 跨服务商拼出的非法引用应在编译期报错
	// const invalidRef: BuiltinModelRef = "openai/deepseek-flash";
	// void invalidRef;
	void ({} as BuiltinModelRef);
});
