import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProviderCatalogs, CATALOG_PROVIDERS, writeProviderCatalogs } from "./catalog.ts";

const MODELS_DEV_URL = "https://models.dev/api.json";
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(scriptsDir, "..");
const fixturePath = join(scriptsDir, "fixtures", "models-dev.json");
const outputDir = join(packageRoot, "src", "providers", "data");

const isLive = process.argv.includes("--live");

/** 默认读取仓库内的离线快照，传入 --live 时实时从 models.dev 拉取最新数据。 */
async function loadSourceData(): Promise<unknown> {
	if (!isLive) {
		return JSON.parse(readFileSync(fixturePath, "utf8")) as unknown;
	}

	const response = await fetch(MODELS_DEV_URL);
	if (!response.ok) {
		throw new Error(`拉取 models.dev 失败（HTTP ${response.status}）。`);
	}
	return (await response.json()) as unknown;
}

const rawData = await loadSourceData();
const catalogs = buildProviderCatalogs(rawData, CATALOG_PROVIDERS);
const writtenFiles = writeProviderCatalogs(catalogs, outputDir);

for (const filePath of writtenFiles) {
	console.log(`已生成 ${filePath}`);
}
