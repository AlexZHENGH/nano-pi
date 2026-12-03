import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type ExtensionFactory, type LoadedExtension, loadExtensions } from "./extensions.ts";
import type { SettingsManager } from "./settings.ts";

/** 已加载的项目上下文指令文件（如 `AGENTS.md`）。 */
export type ContextFile = {
	path: string;
	content: string;
};

/** `DefaultResourceLoader` 构造参数。 */
export type ResourceLoaderOptions = {
	cwd: string;
	agentDir: string;
	settingsManager?: SettingsManager;
	/** 可选的内存扩展工厂列表（常用于 SDK 集成与离线测试）。 */
	extensionFactories?: ExtensionFactory[];
	/** 可选的磁盘扩展脚本路径列表（常用于 CLI `--extension` 参数）。 */
	additionalExtensionPaths?: string[];
};

/** 供系统提示词拼装使用的工具摘要。 */
export type PromptToolSummary = {
	name: string;
	description: string;
};

/**
 * 资源加载器抽象：负责发现并加载项目上下文文件与扩展，以及结合当前工具列表拼装系统提示词。
 * 与官方 `pi-coding-agent` 的差异：保留 `reload`、`getContextFiles`、`getExtensions` 与
 * `buildSystemPrompt` 四个核心方法，省略了 Skills 与提示词模板的加载接口。
 */
export type ResourceLoader = {
	reload(): Promise<void>;
	getContextFiles(): ContextFile[];
	getExtensions(): LoadedExtension[];
	buildSystemPrompt(tools: PromptToolSummary[]): string;
};

/**
 * 默认项目上下文、扩展与系统提示词加载器：
 * 负责发现并加载 `agentDir/AGENTS.md` 与 `cwd/AGENTS.md`，加载传入的扩展工厂与扩展脚本，
 * 并在创建会话时组装标准 Coding Agent 系统提示词。
 * 与官方 `pi-coding-agent` 的差异：省略了向上逐级扫描父目录、Skills 发现与提示词模板加载。
 */
export class DefaultResourceLoader implements ResourceLoader {
	private readonly cwd: string;
	private readonly agentDir: string;
	private readonly extensionFactories: ExtensionFactory[];
	private readonly additionalExtensionPaths: string[];
	private contextFiles: ContextFile[] = [];
	private extensions: LoadedExtension[] = [];

	constructor(options: ResourceLoaderOptions) {
		this.cwd = resolve(options.cwd);
		this.agentDir = resolve(options.agentDir);
		this.extensionFactories = options.extensionFactories ?? [];
		this.additionalExtensionPaths = options.additionalExtensionPaths ?? [];
	}

	/** 重新扫描并加载全局与项目目录下的 `AGENTS.md` 文件以及全部扩展。 */
	async reload(): Promise<void> {
		const candidates = [join(this.agentDir, "AGENTS.md"), join(this.cwd, "AGENTS.md")];
		const loaded: ContextFile[] = [];
		const seen = new Set<string>();

		for (const filePath of candidates) {
			if (seen.has(filePath) || !existsSync(filePath)) {
				continue;
			}
			seen.add(filePath);
			const content = readFileSync(filePath, "utf8").trim();
			if (content) {
				loaded.push({ path: filePath, content });
			}
		}

		this.contextFiles = loaded;
		this.extensions = await loadExtensions({
			cwd: this.cwd,
			extensionFactories: this.extensionFactories,
			additionalExtensionPaths: this.additionalExtensionPaths,
		});
	}

	/** 返回已加载的全部 `AGENTS.md` 文件。 */
	getContextFiles(): ContextFile[] {
		return [...this.contextFiles];
	}

	/** 返回已加载的全部扩展。 */
	getExtensions(): LoadedExtension[] {
		return [...this.extensions];
	}

	/** 结合当前工具列表与已加载的 `AGENTS.md` 生成 Coding Agent 系统提示词。 */
	buildSystemPrompt(tools: PromptToolSummary[]): string {
		const sections: string[] = [
			"You are a coding assistant running inside nano-pi. Help users inspect files, run commands, and modify code accurately.",
		];

		if (tools.length > 0) {
			const toolLines = tools.map((t) => `- ${t.name}: ${t.description}`);
			sections.push(`<tools>\n${toolLines.join("\n")}\n</tools>`);
		}

		// 仅针对当前实际挂载的工具拼装使用约束，避免提示词与工具列表不一致。
		const toolNames = new Set(tools.map((t) => t.name));
		const rules: string[] = [];
		if (toolNames.has("read")) {
			rules.push("- Use read to inspect files before editing them.");
		}
		if (toolNames.has("edit") && toolNames.has("write")) {
			rules.push(
				"- Use edit for targeted exact replacements; use write only for new files or full rewrites.",
			);
		} else if (toolNames.has("edit")) {
			rules.push("- Use edit for targeted exact replacements.");
		} else if (toolNames.has("write")) {
			rules.push("- Use write to create or update files.");
		}
		if (toolNames.has("bash")) {
			rules.push("- Use bash to run tests and verify your changes.");
		}
		rules.push("- Be concise and clear in your responses.");
		sections.push(`<rules>\n${rules.join("\n")}\n</rules>`);

		if (this.contextFiles.length > 0) {
			const blocks = this.contextFiles.map(
				(file) =>
					`<project_instructions path="${file.path}">\n${file.content}\n</project_instructions>`,
			);
			sections.push(`<project_context>\n${blocks.join("\n\n")}\n</project_context>`);
		}

		return sections.join("\n\n");
	}
}
