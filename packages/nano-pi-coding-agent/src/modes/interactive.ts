import { contentText } from "nano-pi-ai";
import {
	Box,
	Container,
	Input,
	Loader,
	matchesKey,
	ProcessTerminal,
	ScrollView,
	type Terminal,
	Text,
	TruncatedText,
	TuiAltScreen,
	VStack,
} from "nano-pi-tui";
import type { ExtensionNotificationType, ExtensionUIContext } from "../core/extensions.ts";
import type { AgentSession } from "../core/session.ts";

/** `createInteractiveTui()` 的配置选项。 */
export type InteractiveTuiOptions = {
	/** 顶部固定标题栏文案。 */
	title?: string;
	/** 用户触发 `/quit` 或 `Ctrl+C` 时的退出回调。 */
	onExit?: () => void;
};

/** `runInteractiveMode()` 的配置选项。 */
export type InteractiveModeOptions = InteractiveTuiOptions & {
	/** 可选终端实例（默认 `new ProcessTerminal()`，测试时可注入内存终端）。 */
	terminal?: Terminal;
	/** 可选初始提示词：进入全屏并绑定扩展后自动发起首轮对话。 */
	initialPrompt?: string;
};

/** 暴露给测试与运行入口的交互式终端控制句柄。 */
export type InteractiveTuiApp = {
	root: VStack;
	messages: Container;
	scrollView: ScrollView;
	input: Input;
	uiContext: ExtensionUIContext;
	/** 以编程方式提交一行输入（普通提示词或 `/compact` / `/tree` / `/quit`）。 */
	submitLine(raw: string): Promise<void>;
	/** 释放事件订阅与加载动画资源。 */
	dispose(): void;
};

const IDLE_STATUS = "空闲（/tree 分支，/compact 压缩，/quit 退出，Escape 中止）";

/** 生成左上角带 ANSI 配色 `π` 小图标的 3 行顶部标题栏。 */
function buildHeaderLines(title: string, tools: string[]): string[] {
	const bright = "\x1b[38;5;42m";
	const mid = "\x1b[38;5;36m";
	const bold = "\x1b[1m";
	const dim = "\x1b[2m";
	const reset = "\x1b[0m";

	return [
		`${bright}▄▄▄▄▄${reset}   ${bold}${title}${reset}`,
		`${mid} █ █ ${reset}   ${dim}tools: ${tools.join(", ")}${reset}`,
		`${mid} ▀ ▀ ${reset}   ${dim}/tree 分支 · /compact 压缩 · /quit 退出${reset}`,
	];
}

/** 将当前会话树格式化为简洁可读的多行文本，标出当前活跃叶节点 `*`。 */
export function formatSessionTreeLines(session: AgentSession): string {
	const entries = session.sessionManager.getEntries();
	const leafId = session.sessionManager.getLeafId();
	if (entries.length === 0) {
		return "(当前会话尚无历史条目)";
	}

	return entries
		.map((entry) => {
			const marker = entry.id === leafId ? "*" : " ";
			const parent = entry.parentId ?? "root";
			if (entry.type === "compaction") {
				return `${marker} ${entry.id} (parent=${parent}) [compaction] firstKept=${entry.firstKeptEntryId}`;
			}
			const msg = entry.message;
			const raw =
				msg.role === "user"
					? msg.content
					: msg.role === "assistant" || msg.role === "toolResult"
						? contentText(msg.content)
						: "";
			const preview = raw.replace(/\s+/g, " ").trim().slice(0, 44);
			return `${marker} ${entry.id} (parent=${parent}) [${msg.role}] ${preview}`;
		})
		.join("\n");
}

/**
 * 构造交互式终端下的宿主 `ExtensionUIContext`：
 * - `setStatus(key, text)`：维护扩展状态表（`text === undefined` 时删除该键）并刷新底部状态栏；
 * - `notify(message, type)`：在消息流中追加一条带级别前缀的通知文本并请求重绘。
 */
export function createInteractiveUIContext(callbacks: {
	onStatusChange(statuses: ReadonlyMap<string, string>): void;
	onNotify(message: string, type: ExtensionNotificationType): void;
}): ExtensionUIContext {
	const statuses = new Map<string, string>();
	return {
		setStatus(key, text) {
			if (!text) {
				statuses.delete(key);
			} else {
				statuses.set(key, text);
			}
			callbacks.onStatusChange(statuses);
		},
		notify(message, type = "info") {
			callbacks.onNotify(message, type);
		},
	};
}

/**
 * 解析并执行交互式斜杠命令，返回 `true` 表示已作为命令处理，返回 `false` 表示应按普通提示词发给模型：
 * - `/quit` 或 `/exit`：调用 `handlers.requestExit()`；
 * - `/compact [自定义指令]`：调用 `await session.compact(instructions)`，用 `handlers.appendNotice()` 展示摘要结果；
 * - `/tree`：用 `handlers.appendNotice()` 展示 `formatSessionTreeLines(session)`；
 * - `/tree <entryId>`：调用 `session.sessionManager.branch(entryId)`，用 `session.sessionManager.buildSessionContext().messages`
 *   替换 `session.agent.state.messages`，调用 `handlers.rebuildMessages()` 重绘消息区并提示切换成功。
 */
export async function handleSlashCommand(
	session: AgentSession,
	rawLine: string,
	handlers: {
		appendNotice(text: string): void;
		rebuildMessages(): void;
		requestExit(): void;
	},
): Promise<boolean> {
	const trimmed = rawLine.trim();
	if (!trimmed.startsWith("/")) {
		return false;
	}

	const spaceIndex = trimmed.indexOf(" ");
	const cmd = (spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex)).toLowerCase();
	const arg = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1).trim();

	if (cmd === "/quit" || cmd === "/exit") {
		handlers.requestExit();
		return true;
	}

	if (cmd === "/tree") {
		if (!arg) {
			handlers.appendNotice(`--- 会话树 ---\n${formatSessionTreeLines(session)}`);
			return true;
		}
		try {
			session.sessionManager.branch(arg);
			const rebuilt = session.sessionManager.buildSessionContext();
			session.agent.state.messages = [...rebuilt.messages];
			handlers.rebuildMessages();
			handlers.appendNotice(
				`[info] 已切换到分支节点 ${arg}（当前上下文消息数：${session.messages.length}）`,
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			handlers.appendNotice(`[error] 切换分支失败：${message}`);
		}
		return true;
	}

	if (cmd === "/compact") {
		try {
			const before = session.messages.length;
			const result = await session.compact(arg || undefined);
			handlers.rebuildMessages();
			handlers.appendNotice(
				`[info] 上下文压缩完成：消息数 ${before} → ${session.messages.length}（firstKept=${result.firstKeptEntryId}，tokensBefore≈${result.tokensBefore}）`,
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			handlers.appendNotice(`[error] 上下文压缩失败：${message}`);
		}
		return true;
	}

	handlers.appendNotice(`[warning] 未知命令：${cmd}（支持 /tree、/compact、/quit）`);
	return true;
}

/**
 * 在给定的 `TuiAltScreen` 实例上装配完整的 Coding Agent 交互式终端界面：
 * - 顶部固定标题栏、中间可滚动消息/工具卡片区、底部加载槽 + 单行输入框 + 状态栏；
 * - 订阅 `session.subscribe()` 实时渲染流式助手文本与工具执行卡片；
 * - 暴露 `uiContext` 供 `session.bindExtensions({ uiContext })` 承接扩展状态栏与通知。
 */
export function createInteractiveTui(
	tui: TuiAltScreen,
	session: AgentSession,
	options: InteractiveTuiOptions = {},
): InteractiveTuiApp {
	const messages = new Container();
	const scrollView = new ScrollView(messages, {
		follow: "end",
		primary: true,
		scrollbar: "auto",
	});
	const loaderSlot = new Container();
	const statusContainer = new Container();
	const input = new Input({
		prompt: "> ",
		placeholder: "输入消息或 /tree、/compact、/quit（Escape 中止）",
	});

	let baseStatus = IDLE_STATUS;
	let extStatusText = "";

	const renderStatus = () => {
		const line = extStatusText ? `${baseStatus} | ${extStatusText}` : baseStatus;
		statusContainer.clear();
		statusContainer.addChild(new TruncatedText(line));
		tui.requestRender();
	};

	const setBaseStatus = (text: string) => {
		baseStatus = text;
		renderStatus();
	};

	const appendNotice = (text: string) => {
		messages.addChild(new Text(text, 0, 0));
		tui.requestRender();
	};

	/** 根据当前 `session.messages` 全量重绘消息区（用于启动恢复或 `/tree <id>` 切分支后）。 */
	const rebuildMessages = () => {
		messages.clear();
		for (const msg of session.messages) {
			if (msg.role === "user") {
				messages.addChild(new Text(`你: ${msg.content}`, 0, 0));
			} else if (msg.role === "assistant") {
				const text = contentText(msg.content).trim();
				if (text) {
					messages.addChild(new Text(`助手: ${text}`, 0, 0));
				}
			} else if (msg.role === "toolResult") {
				const preview = contentText(msg.content).trim().slice(0, 120) || "(无输出)";
				const box = new Box(1, 0);
				box.addChild(new Text(`${msg.isError ? "✗" : "✓"} ${msg.toolName}: ${preview}`, 0, 0));
				messages.addChild(box);
			}
		}
		tui.requestRender();
	};

	const header = new Container();
	const headerTitle = options.title ?? `nano-pi · ${session.agent.state.model.id}`;
	for (const line of buildHeaderLines(headerTitle, session.getActiveToolNames())) {
		header.addChild(new TruncatedText(line));
	}

	const dock = new VStack([loaderSlot, input, statusContainer]);
	const root = new VStack(
		[header, { component: scrollView, basis: 0, grow: 1, shrink: 1, minSize: 1 }, dock],
		{ gap: 1 },
	);
	tui.setLayoutRoot(root);
	rebuildMessages();
	renderStatus();

	let activeLoader: Loader | undefined;
	const startLoader = (label: string) => {
		activeLoader?.stop();
		const loader = new Loader(
			tui,
			(s) => s,
			(s) => s,
			label,
		);
		activeLoader = loader;
		loaderSlot.clear();
		loaderSlot.addChild(loader);
		loader.start();
	};
	const stopLoader = () => {
		activeLoader?.stop();
		activeLoader = undefined;
		loaderSlot.clear();
		tui.requestRender();
	};

	let activeAssistantText: Text | undefined;
	const toolCards = new Map<string, { box: Box; text: Text }>();

	const unsubscribeSession = session.subscribe((event) => {
		if (event.type === "agent_start") {
			setBaseStatus("运行中（Escape 可中止）");
			startLoader("正在思考...");
		} else if (event.type === "message_start" && event.message.role === "assistant") {
			activeAssistantText = new Text("助手: ", 0, 0);
			messages.addChild(activeAssistantText);
			tui.requestRender();
		} else if (event.type === "message_update" && event.message.role === "assistant") {
			if (!activeAssistantText) {
				activeAssistantText = new Text("助手: ", 0, 0);
				messages.addChild(activeAssistantText);
			}
			activeAssistantText.setText(`助手: ${contentText(event.message.content)}`);
			tui.requestRender();
		} else if (event.type === "message_end" && event.message.role === "assistant") {
			const finalText = contentText(event.message.content);
			if (activeAssistantText && finalText) {
				activeAssistantText.setText(`助手: ${finalText}`);
			}
			activeAssistantText = undefined;
			tui.requestRender();
		} else if (event.type === "tool_execution_start") {
			const box = new Box(1, 0);
			const text = new Text(`⚙ ${event.toolName}(${JSON.stringify(event.args)})`, 0, 0);
			box.addChild(text);
			messages.addChild(box);
			toolCards.set(event.toolCallId, { box, text });
			startLoader(`正在执行 ${event.toolName}...`);
			tui.requestRender();
		} else if (event.type === "tool_execution_end") {
			const card = toolCards.get(event.toolCallId);
			const preview =
				contentText(event.result.content).replace(/\s+/g, " ").trim().slice(0, 120) || "(无输出)";
			const icon = event.isError ? "✗" : "✓";
			if (card) {
				card.text.setText(`${icon} ${event.toolName}: ${preview}`);
				toolCards.delete(event.toolCallId);
			}
			startLoader("正在整理结果...");
			tui.requestRender();
		} else if (event.type === "agent_end") {
			stopLoader();
			setBaseStatus(IDLE_STATUS);
		}
	});

	const uiContext = createInteractiveUIContext({
		onStatusChange(statuses) {
			extStatusText = [...statuses.values()].join(" · ");
			renderStatus();
		},
		onNotify(message, type) {
			appendNotice(`[${type}] ${message}`);
		},
	});

	const requestExit = () => {
		options.onExit?.();
	};

	const submitLine = async (raw: string): Promise<void> => {
		const trimmed = raw.trim();
		if (!trimmed) {
			return;
		}

		const handled = await handleSlashCommand(session, trimmed, {
			appendNotice,
			rebuildMessages,
			requestExit,
		});
		if (handled) {
			return;
		}

		if (session.agent.state.isStreaming) {
			session.agent.steer({
				role: "user",
				content: trimmed,
				timestamp: Date.now(),
			});
			appendNotice(`你（引导）: ${trimmed}`);
			return;
		}

		appendNotice(`你: ${trimmed}`);
		try {
			await session.prompt(trimmed);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			appendNotice(`[error] 执行失败：${message}`);
		}
	};

	input.onSubmit = (value) => {
		input.setValue("");
		void submitLine(value);
	};

	// 防误触 Ctrl+C：输入框非空时先清空输入；输入框为空时首次提示，1.5 秒内再按一次才退出。
	let lastCtrlCAt = 0;
	const removeInputListener = tui.addInputListener((data) => {
		if (matchesKey(data, "ctrl+c")) {
			if (input.getValue().length > 0) {
				input.setValue("");
				lastCtrlCAt = 0;
				tui.requestRender();
				return { consume: true };
			}
			const now = Date.now();
			if (now - lastCtrlCAt <= 1500) {
				requestExit();
			} else {
				lastCtrlCAt = now;
				setBaseStatus("再按一次 Ctrl+C 或输入 /quit 退出");
			}
			return { consume: true };
		}
		if (matchesKey(data, "escape") && session.agent.state.isStreaming) {
			session.abort();
			appendNotice("[info] 已请求中止当前输出");
			return { consume: true };
		}
		return undefined;
	});
	tui.setFocus(input);

	return {
		root,
		messages,
		scrollView,
		input,
		uiContext,
		submitLine,
		dispose() {
			stopLoader();
			removeInputListener();
			unsubscribeSession();
		},
	};
}

/**
 * 启动全屏交互式 Coding Agent 终端模式，直到用户按 `Ctrl+C` 或输入 `/quit` 退出。
 */
export async function runInteractiveMode(
	session: AgentSession,
	options: InteractiveModeOptions = {},
): Promise<void> {
	const terminal = options.terminal ?? new ProcessTerminal();
	const tui = new TuiAltScreen(terminal);

	let resolveExit: (() => void) | undefined;
	const exitPromise = new Promise<void>((resolve) => {
		resolveExit = resolve;
	});

	const app = createInteractiveTui(tui, session, {
		...options,
		onExit() {
			options.onExit?.();
			resolveExit?.();
		},
	});

	tui.start();
	try {
		await session.bindExtensions({ uiContext: app.uiContext });
		if (options.initialPrompt?.trim()) {
			void app.submitLine(options.initialPrompt);
		}
		await exitPromise;
	} finally {
		app.dispose();
		tui.stop();
	}
}
