import type { Agent, AgentToolResult } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import {
	Box,
	Container,
	Input,
	Loader,
	matchesKey,
	ScrollView,
	Text,
	TruncatedText,
	type TuiAltScreen,
	VStack,
} from "@earendil-works/pi-tui";

/** 搭建最简 Agent TUI 时的可选配置。 */
export type AgentTuiOptions = {
	/** 顶部固定标题栏文案，默认为 `"nano-pi · Agent TUI"`。 */
	title?: string;
	/** 按下 `Ctrl+C` 请求退出时触发的清理回调。 */
	onExit?: () => void;
};

/** 暴露给测试与 CLI 的 Agent TUI 控制句柄。 */
export type AgentTuiApp = {
	root: VStack;
	messages: Container;
	scrollView: ScrollView;
	loaderSlot: Container;
	input: Input;
	dispose: () => void;
};

const IDLE_STATUS = "状态：空闲（PageUp/PageDown 翻页，Ctrl+C 退出）";

/** 从工具执行结果对象中提取纯文本摘要，用于工具卡片原地更新。 */
function extractToolText(result: unknown): string {
	const typed = result as AgentToolResult<unknown> | undefined;
	const text = contentText(typed?.content ?? []).trim();
	return text || "已完成";
}

/**
 * 将 `Agent` 事件流桥接到 `TuiAltScreen` 全屏组件树：
 * 顶部固定标题栏 + 中间可滚动消息区（流式助手文本与原地刷新的工具卡片）+
 * 底部固定停靠区（加载动画、单行输入框与状态栏）。
 * @param tui 已创建的 `TuiAltScreen` 备用屏渲染器实例。
 * @param agent 已配置模型、工具与 `streamFn` 的 `Agent` 实例。
 * @param options 标题与退出回调。
 */
export function createAgentTui(
	tui: TuiAltScreen,
	agent: Agent,
	options: AgentTuiOptions = {},
): AgentTuiApp {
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
		placeholder:
			"输入消息按 Enter 发送（运行中可引导，Escape 中止，Ctrl+C 退出）",
	});

	const setStatus = (status: string) => {
		statusContainer.clear();
		statusContainer.addChild(new TruncatedText(status));
		tui.requestRender();
	};

	const dock = new VStack([loaderSlot, input, statusContainer]);
	const root = new VStack(
		[
			new TruncatedText(options.title ?? "nano-pi · Agent TUI"),
			{ component: scrollView, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			dock,
		],
		{ gap: 1 },
	);
	tui.setLayoutRoot(root);
	setStatus(IDLE_STATUS);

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

	// 1. 订阅 agent.subscribe((event) => ...) 并把事件映射到 TUI 组件树：
	//    - 在闭包里准备 activeAssistantText（Text | undefined）、activeAssistantBuffer（string）和 toolCards（Map<string, Text>）；
	//    - agent_start：调用 startLoader("思考中...")，将状态栏更新为 "状态：生成中（输入可引导，Escape 中止）"；
	//    - message_start（role === "assistant"）：重置 activeAssistantText 与 activeAssistantBuffer；
	//    - message_update（assistantMessageEvent.type === "text_delta"）：累加 delta，
	//      首次收到时创建 Text(`[Assistant] ${activeAssistantBuffer}`, 0, 0) 追加进 messages，
	//      后续直接 activeAssistantText.setText(...) 原地刷新并调用 tui.requestRender()；
	//    - tool_execution_start：创建 Box(1, 0) 包裹 Text(`[Tool] ${event.toolName}: 执行中...`, 0, 0)，
	//      以 event.toolCallId 为键存入 toolCards，追加进 messages 并请求刷新；
	//    - tool_execution_update：从 toolCards 取出对应 Text，用 extractToolText(event.partialResult) 原地更新；
	//    - tool_execution_end：从 toolCards 取出对应 Text，按 event.isError 原地更新为
	//      `[Tool] ${event.toolName} [Error]: ${text}` 或 `[Tool] ${event.toolName}: ${text}`，并从 toolCards 删除；
	//    - agent_end：调用 stopLoader()、清空助手流式引用并将状态栏恢复为 IDLE_STATUS。
	let activeAssistantText: Text | undefined;
	let activeAssistantBuffer = "";
	const toolCards = new Map<string, Text>();

	const unsubscribe = agent.subscribe((event) => {
		switch (event.type) {
			case "agent_start":
				startLoader("思考中...");
				setStatus("状态：生成中（输入可引导，Escape 中止）");
				break;
			case "message_start":
				if (event.message.role === "assistant") {
					activeAssistantText = undefined;
					activeAssistantBuffer = "";
				}
				break;
			case "message_update":
				if (event.assistantMessageEvent.type === "text_delta") {
					activeAssistantBuffer += event.assistantMessageEvent.delta;
					if (!activeAssistantText) {
						activeAssistantText = new Text(
							`[Assistant] ${activeAssistantBuffer}`,
							0,
							0,
						);
						messages.addChild(activeAssistantText);
					} else {
						activeAssistantText.setText(`[Assistant] ${activeAssistantBuffer}`);
					}
					tui.requestRender();
				}
				break;
			case "tool_execution_start": {
				const cardText = new Text(`[Tool] ${event.toolName}: 执行中...`, 0, 0);
				const cardBox = new Box(1, 0);
				cardBox.addChild(cardText);
				toolCards.set(event.toolCallId, cardText);
				messages.addChild(cardBox);
				tui.requestRender();
				break;
			}
			case "tool_execution_update": {
				const cardText = toolCards.get(event.toolCallId);
				if (cardText) {
					cardText.setText(
						`[Tool] ${event.toolName}: ${extractToolText(event.partialResult)}`,
					);
					tui.requestRender();
				}
				break;
			}
			case "tool_execution_end": {
				const cardText = toolCards.get(event.toolCallId);
				if (cardText) {
					const summary = extractToolText(event.result);
					cardText.setText(
						event.isError
							? `[Tool] ${event.toolName} [Error]: ${summary}`
							: `[Tool] ${event.toolName}: ${summary}`,
					);
					toolCards.delete(event.toolCallId);
					tui.requestRender();
				}
				break;
			}
			case "agent_end":
				stopLoader();
				activeAssistantText = undefined;
				activeAssistantBuffer = "";
				setStatus(IDLE_STATUS);
				break;
			default:
				break;
		}
	});

	// 2. 设置焦点（tui.setFocus(input)）、注册全局快捷键与绑定 input.onSubmit：
	//    - tui.addInputListener：
	//      * matchesKey(data, "ctrl+c")：调用 agent.abort()、stopLoader()、tui.stop() 与 options.onExit?.()，返回 { consume: true }；
	//      * matchesKey(data, "escape") 且 agent.state.isStreaming 为 true：调用 agent.abort()、
	//        向 messages 追加 Text("[System] 已请求中止当前回复", 0, 0) 并请求刷新，返回 { consume: true }；
	//    - input.onSubmit：
	//      * 去除首尾空白，空字符串直接忽略，随后清空输入框（input.setValue("")）；
	//      * 若 agent.state.isStreaming 为 true：向 messages 追加 Text(`[Steer] ${text}`, 0, 0) 并请求刷新，
	//        调用 agent.steer({ role: "user", content: text, timestamp: Date.now() })；
	//      * 否则：向 messages 追加 Text(`[User] ${text}`, 0, 0) 并请求刷新，调用 agent.prompt(text)
	//        （用 .catch() 兜底异常，把错误信息写入 `[System] 错误：...` 避免未捕获拒绝）。
	tui.setFocus(input);
	const removeInputListener = tui.addInputListener((data) => {
		if (matchesKey(data, "ctrl+c")) {
			agent.abort();
			stopLoader();
			tui.stop();
			options.onExit?.();
			return { consume: true };
		}
		if (matchesKey(data, "escape") && agent.state.isStreaming) {
			agent.abort();
			messages.addChild(new Text("[System] 已请求中止当前回复", 0, 0));
			tui.requestRender();
			return { consume: true };
		}
		return undefined;
	});

	input.onSubmit = (raw) => {
		const text = raw.trim();
		if (!text) return;
		input.setValue("");

		if (agent.state.isStreaming) {
			messages.addChild(new Text(`[Steer] ${text}`, 0, 0));
			tui.requestRender();
			agent.steer({
				role: "user",
				content: text,
				timestamp: Date.now(),
			});
			return;
		}

		messages.addChild(new Text(`[User] ${text}`, 0, 0));
		tui.requestRender();
		void agent.prompt(text).catch((err) => {
			const message = err instanceof Error ? err.message : String(err);
			messages.addChild(new Text(`[System] 错误：${message}`, 0, 0));
			tui.requestRender();
		});
	};

	return {
		root,
		messages,
		scrollView,
		loaderSlot,
		input,
		dispose: () => {
			unsubscribe();
			removeInputListener();
			stopLoader();
		},
	};
}
