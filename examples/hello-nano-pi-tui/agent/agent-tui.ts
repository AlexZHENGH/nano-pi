import type { Agent, AgentToolResult } from "nano-pi-agent-core";
import { contentText } from "nano-pi-ai";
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
} from "nano-pi-tui";

/** 搭建全自研 Agent TUI 时的可选配置。 */
export type AgentTuiOptions = {
	/** 顶部固定标题栏文案，默认为 `"nano-pi · 自研 Agent TUI"`。 */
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

const IDLE_STATUS = "状态：空闲（滚轮或 PageUp/PageDown 翻页，Ctrl+C 退出）";

/** 从工具执行结果对象中提取纯文本摘要，用于工具卡片原地更新。 */
function extractToolText(result: unknown): string {
	const typed = result as AgentToolResult<unknown> | undefined;
	const text = contentText(typed?.content ?? []).trim();
	return text || "已完成";
}

/**
 * 与第 6.3 课完全相同的 Agent TUI 桥接实现，底层全部替换为自研的
 * `nano-pi-tui` + `nano-pi-agent-core` + `nano-pi-ai`。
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
			new TruncatedText(options.title ?? "nano-pi · 自研 Agent TUI"),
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
