import {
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

/** 交互式终端表单的外部业务回调。 */
export type InteractivePromptHandlers = {
	/** 用户按 Enter 提交非空文本时触发；异步任务完成后调用 `done(reply)` 结束加载并显示回复。 */
	onSubmit: (text: string, done: (reply: string) => void) => void;
	/** 运行中按下 Escape 取消当前任务时触发。 */
	onCancel?: () => void;
	/** 按下 Ctrl+C 请求退出时触发。 */
	onExit?: () => void;
};

/** 暴露给测试与 CLI 的交互式终端控制句柄。 */
export type InteractivePromptApp = {
	root: VStack;
	messages: Container;
	scrollView: ScrollView;
	loaderSlot: Container;
	input: Input;
	isBusy: () => boolean;
	dispose: () => void;
};

/**
 * 与第 6.2 课完全相同的交互式终端表单工厂函数，底层替换为自研的 `nano-pi-tui`。
 */
export function createInteractivePrompt(
	tui: TuiAltScreen,
	handlers: InteractivePromptHandlers,
): InteractivePromptApp {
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
		placeholder: "输入内容后按 Enter 提交（Escape 取消，Ctrl+C 退出）",
	});

	const setStatus = (status: string) => {
		statusContainer.clear();
		statusContainer.addChild(new TruncatedText(status));
		tui.requestRender();
	};

	const dock = new VStack([loaderSlot, input, statusContainer]);
	const root = new VStack(
		[
			new TruncatedText("nano-pi-tui · 自研焦点输入与快捷键演示"),
			{ component: scrollView, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			dock,
		],
		{ gap: 1 },
	);
	tui.setLayoutRoot(root);
	setStatus("状态：空闲");

	let busy = false;
	let requestSeq = 0;
	let activeLoader: Loader | undefined;

	const stopLoader = () => {
		activeLoader?.stop();
		activeLoader = undefined;
		loaderSlot.clear();
		busy = false;
		setStatus("状态：空闲");
	};

	tui.setFocus(input);
	const removeInputListener = tui.addInputListener((data) => {
		if (matchesKey(data, "ctrl+c")) {
			requestSeq += 1;
			stopLoader();
			tui.stop();
			handlers.onExit?.();
			return { consume: true };
		}
		if (matchesKey(data, "escape") && busy) {
			requestSeq += 1;
			stopLoader();
			messages.addChild(new Text("[System] 已取消当前任务", 0, 0));
			tui.requestRender();
			handlers.onCancel?.();
			return { consume: true };
		}
		return undefined;
	});

	input.onSubmit = (raw) => {
		const text = raw.trim();
		if (!text || busy) return;
		input.setValue("");
		messages.addChild(new Text(`[User] ${text}`, 0, 0));

		busy = true;
		requestSeq += 1;
		const currentSeq = requestSeq;
		const loader = new Loader(
			tui,
			(s) => s,
			(s) => s,
			"处理中...",
		);
		activeLoader = loader;
		loaderSlot.clear();
		loaderSlot.addChild(loader);
		loader.start();
		setStatus("状态：处理中（按 Escape 取消）");

		handlers.onSubmit(text, (reply) => {
			if (currentSeq !== requestSeq) return;
			stopLoader();
			messages.addChild(new Text(`[Assistant] ${reply}`, 0, 0));
			tui.requestRender();
		});
	};

	return {
		root,
		messages,
		scrollView,
		loaderSlot,
		input,
		isBusy: () => busy,
		dispose: () => {
			requestSeq += 1;
			stopLoader();
			removeInputListener();
		},
	};
}
