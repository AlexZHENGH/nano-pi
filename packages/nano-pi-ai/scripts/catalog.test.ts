import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildProviderCatalogs, CATALOG_PROVIDERS, writeProviderCatalogs } from "./catalog.ts";

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

it.skip("按目标 provider 提取模型、补齐协议字段并按模型 ID 字典序排序", () => {
	const raw = {
		openai: {
			models: {
				"gpt-5-mini": {
					id: "gpt-5-mini",
					name: "GPT-5 Mini",
					limit: { context: 400000, output: 128000 },
				},
				"gpt-4o-mini": {
					id: "gpt-4o-mini",
					name: "GPT-4o Mini",
					limit: { context: 128000, output: 16384 },
				},
			},
		},
		deepseek: {
			models: {
				"deepseek-flash": {
					id: "deepseek-flash",
					name: "DeepSeek Flash",
					limit: { context: 128000, output: 8192 },
				},
			},
		},
		anthropic: {
			models: {
				"claude-sonnet-4-5": {
					id: "claude-sonnet-4-5",
					name: "Claude Sonnet 4.5",
					limit: { context: 200000, output: 64000 },
				},
			},
		},
	};

	const catalogs = buildProviderCatalogs(raw, CATALOG_PROVIDERS);
	expect(Object.keys(catalogs)).toEqual(["deepseek", "openai"]);
	// gpt-4o-mini 应排在 gpt-5-mini 之前，确保每次生成的 JSON 键顺序一致。
	expect(Object.keys(catalogs.openai)).toEqual(["gpt-4o-mini", "gpt-5-mini"]);
	expect(catalogs.openai["gpt-5-mini"]).toEqual({
		id: "gpt-5-mini",
		name: "GPT-5 Mini",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		contextWindow: 400000,
		maxTokens: 128000,
	});
	expect(catalogs.deepseek["deepseek-flash"]).toEqual({
		id: "deepseek-flash",
		name: "DeepSeek Flash",
		api: "openai-completions",
		provider: "deepseek",
		baseUrl: "https://api.deepseek.com/v1",
		contextWindow: 128000,
		maxTokens: 8192,
	});
});

it.skip("遇到缺失关键字段的脏条目或未收录服务商时安全跳过", () => {
	const raw = {
		openai: {
			models: {
				broken: { name: "缺少 id 与 limit" },
				"bad-limit": {
					id: "bad-limit",
					name: "非法上限",
					limit: { context: "128000", output: 0 },
				},
				"gpt-5": {
					id: "gpt-5",
					name: "GPT-5",
					limit: { context: 400000, output: 128000 },
				},
			},
		},
	};

	const catalogs = buildProviderCatalogs(raw, CATALOG_PROVIDERS);
	expect(catalogs.deepseek).toEqual({});
	expect(Object.keys(catalogs.openai)).toEqual(["gpt-5"]);
});

it.skip("writeProviderCatalogs 生成 Tab 缩进并带末尾换行的 JSON 文件", () => {
	const dir = mkdtempSync(join(tmpdir(), "nano-pi-catalog-"));
	tempDirs.push(dir);

	const catalogs = {
		openai: {
			"gpt-5-mini": {
				id: "gpt-5-mini",
				name: "GPT-5 Mini",
				api: "openai-responses" as const,
				provider: "openai",
				baseUrl: "https://api.openai.com/v1",
				contextWindow: 400000,
				maxTokens: 128000,
			},
		},
	};

	const files = writeProviderCatalogs(catalogs, dir);
	expect(files).toEqual([join(dir, "openai.json")]);

	const text = readFileSync(files[0], "utf8");
	expect(text.endsWith("\n")).toBe(true);
	expect(text).toContain('\t"gpt-5-mini": {');
	expect(JSON.parse(text)).toEqual(catalogs.openai);
});
