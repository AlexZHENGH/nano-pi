import {
	Box,
	Container,
	ScrollView,
	Text,
	TruncatedText,
	type TuiAltScreen,
	VStack,
} from "nano-pi-tui";

/** 创建最简全屏对话面板时的初始文案。 */
export type TranscriptLayoutOptions = {
	title: string;
	initialStatus: string;
};

/** 暴露给测试与 CLI 的对话面板操作句柄。 */
export type TranscriptLayout = {
	root: VStack;
	messages: Container;
	scrollView: ScrollView;
	appendMessage: (role: "user" | "assistant", content: string) => Text;
	appendToolCard: (toolName: string, summary: string) => Box;
	updateAssistantText: (text: string) => void;
	setStatus: (status: string) => void;
};

/**
 * 与第 6.1 课完全相同的对话面板工厂函数，底层替换为自研的 `nano-pi-tui`。
 */
export function buildTranscriptLayout(
	tui: TuiAltScreen,
	options: TranscriptLayoutOptions,
): TranscriptLayout {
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

	const appendMessage = (role: "user" | "assistant", content: string): Text => {
		const label = role === "user" ? "[User]" : "[Assistant]";
		const node = new Text(`${label} ${content}`, 0, 0);
		messages.addChild(node);
		if (role === "assistant") {
			activeAssistantText = node;
		}
		tui.requestRender();
		return node;
	};

	const appendToolCard = (toolName: string, summary: string): Box => {
		const card = new Box(1, 0);
		card.addChild(new Text(`[Tool] ${toolName}: ${summary}`, 0, 0));
		messages.addChild(card);
		tui.requestRender();
		return card;
	};

	const updateAssistantText = (text: string): void => {
		if (!activeAssistantText) {
			appendMessage("assistant", text);
			return;
		}
		activeAssistantText.setText(`[Assistant] ${text}`);
		tui.requestRender();
	};

	const setStatus = (status: string): void => {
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
