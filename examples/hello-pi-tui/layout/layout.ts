import {
	Box,
	Container,
	ScrollView,
	Text,
	TruncatedText,
	type TuiAltScreen,
	VStack,
} from "@earendil-works/pi-tui";

/** 构造最简全屏对话面板布局时的初始标题与状态栏文案。 */
export type TranscriptLayoutOptions = {
	title: string;
	initialStatus: string;
};

/** 暴露给应用层操作备用屏 TUI 组件树的控制句柄。 */
export type TranscriptLayout = {
	/** 根纵向弹性容器（顶部标题 + 中间可滚动消息区 + 底部状态栏）。 */
	root: VStack;
	/** 仅包含对话消息与工具卡片的纵向容器。 */
	messages: Container;
	/** 包裹 `messages` 的视口滚动容器，自动跟随最新消息并支持翻页滚动。 */
	scrollView: ScrollView;
	/** 向消息区追加一条用户或助手消息，并请求 TUI 差分刷新。 */
	appendMessage: (role: "user" | "assistant", content: string) => void;
	/** 向消息区追加一张带左右内边距的工具调用卡片（`Box`），并请求 TUI 差分刷新。 */
	appendToolCard: (toolName: string, summary: string) => void;
	/** 原地更新最近一条助手消息的文本内容并请求 TUI 差分刷新（用于流式输出）。 */
	updateAssistantText: (text: string) => void;
	/** 更新底部单行截断状态栏并请求 TUI 差分刷新。 */
	setStatus: (status: string) => void;
};

/**
 * 用 `@earendil-works/pi-tui` 的备用屏布局组件搭建最简 Agent 全屏对话骨架：
 * 顶部单行标题（`TruncatedText`）+ 中间自适应高度的可滚动消息区（`ScrollView`，`basis: 0, grow: 1, shrink: 1`）+ 底部固定状态栏（`TruncatedText`）。
 * @param tui 已创建的 `TuiAltScreen` 备用屏渲染器实例。
 * @param options 初始标题与状态栏文案。
 */
export function buildTranscriptLayout(
	tui: TuiAltScreen,
	options: TranscriptLayoutOptions,
): TranscriptLayout {
	// 1. 创建消息容器 messages、ScrollView(messages, { follow: "end", primary: true, scrollbar: "auto" })、
	//    底部状态栏容器（内放 TruncatedText(options.initialStatus)），
	//    再用 VStack([new TruncatedText(options.title), { component: scrollView, basis: 0, grow: 1, shrink: 1, minSize: 1 }, statusContainer], { gap: 1 })
	//    组装全屏布局，最后通过 tui.setLayoutRoot(root) 设为备用屏根布局。
	const messages = new Container();
	const scrollView = new ScrollView(messages, {
		follow: "end",
		primary: true,
		scrollbar: "auto",
	});
	const statusContainer = new Container();
	statusContainer.addChild(new TruncatedText(options.initialStatus));

	const root = new VStack(
		[
			new TruncatedText(options.title),
			{ component: scrollView, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			statusContainer,
		],
		{ gap: 1 },
	);
	tui.setLayoutRoot(root);

	let activeAssistantText: Text | undefined;

	// 2. 实现四个更新方法（每次修改组件后都要调用 tui.requestRender() 触发备用屏视口内按行差分渲染）：
	//    - appendMessage(role, content)：创建 Text(`${label} ${content}`, 0, 0) 追加进 messages；
	//      若 role === "assistant"，记录该 Text 引用供 updateAssistantText() 原地更新；
	//    - appendToolCard(toolName, summary)：创建 Box(1, 0)，内放 Text(`[Tool] ${toolName}: ${summary}`, 0, 0) 后追加进 messages；
	//    - updateAssistantText(text)：若已有助手 Text 则直接调用 setText(`[Assistant] ${text}`)，否则先追加一条再更新；
	//    - setStatus(status)：清空状态栏容器并放入新的 TruncatedText(status)。
	const appendMessage = (role: "user" | "assistant", content: string) => {
		const label = role === "user" ? "[User]" : "[Assistant]";
		const textComponent = new Text(`${label} ${content}`, 0, 0);
		messages.addChild(textComponent);
		if (role === "assistant") {
			activeAssistantText = textComponent;
		}
		tui.requestRender();
	};

	const appendToolCard = (toolName: string, summary: string) => {
		const card = new Box(1, 0);
		card.addChild(new Text(`[Tool] ${toolName}: ${summary}`, 0, 0));
		messages.addChild(card);
		tui.requestRender();
	};

	const updateAssistantText = (text: string) => {
		if (!activeAssistantText) {
			appendMessage("assistant", text);
			return;
		}
		activeAssistantText.setText(`[Assistant] ${text}`);
		tui.requestRender();
	};

	const setStatus = (status: string) => {
		statusContainer.clear();
		statusContainer.addChild(new TruncatedText(status));
		tui.requestRender();
	};

	return {
		root,
		messages,
		scrollView,
		appendMessage,
		appendToolCard,
		updateAssistantText,
		setStatus,
	};
}
