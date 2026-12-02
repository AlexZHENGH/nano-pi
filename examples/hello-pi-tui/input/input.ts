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
} from "@earendil-works/pi-tui";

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
 * 在备用屏视口中搭建带焦点输入（`Input`）、加载动画（`Loader`）与全局快捷键（`Escape` / `Ctrl+C`）的交互式终端面板：
 * 顶部标题栏固定在视口顶端，中间消息区由 `ScrollView` 自适应伸缩，底部由 `Loader` 槽位、输入框和状态栏组成固定停靠区。
 * @param tui 已创建的 `TuiAltScreen` 备用屏渲染器实例。
 * @param handlers 提交、取消与退出的业务回调。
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

	// 底部停靠区固定在视口下方：依次放置加载指示槽位、单行输入框与状态栏。
	const dock = new VStack([loaderSlot, input, statusContainer]);
	const root = new VStack(
		[
			new TruncatedText("nano-pi · 交互输入与快捷键演示"),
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

	// 辅助函数：停止并卸载当前 Loader，将状态切回空闲。
	const stopLoader = () => {
		activeLoader?.stop();
		activeLoader = undefined;
		loaderSlot.clear();
		busy = false;
		setStatus("状态：空闲");
	};

	// 1. 将焦点交给 input（tui.setFocus(input)），并注册 tui.addInputListener((data) => ...)：
	//    - matchesKey(data, "ctrl+c")：停止加载动画与 TUI（stopLoader() + tui.stop()），调用 handlers.onExit?.()，返回 { consume: true }；
	//    - matchesKey(data, "escape") 且 busy 为 true：调用 stopLoader()、向 messages 追加 "[System] 已取消当前任务"、
	//      调用 handlers.onCancel?.()，返回 { consume: true }。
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

	// 2. 绑定 input.onSubmit：
	//    - 去除首尾空白，空字符串直接忽略；若当前 busy 也直接忽略；
	//    - 清空输入框（input.setValue("")），向 messages 追加 Text(`[User] ${text}`, 0, 0)；
	//    - 将 busy 置为 true，创建 Loader(tui, (s) => s, (s) => s, "处理中...") 放入 loaderSlot 并调用 start()，更新状态栏；
	//    - 调用 handlers.onSubmit(text, done)：done(reply) 仅在本次请求仍处于活跃状态时生效——
	//      调用 stopLoader()，向 messages 追加 Text(`[Assistant] ${reply}`, 0, 0) 并请求刷新。
	input.onSubmit = (raw) => {
		const text = raw.trim();
		if (!text || busy) {
			return;
		}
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
			// 若本次请求已被 Escape 取消或已退出，忽略过期回调，避免污染消息流。
			if (currentSeq !== requestSeq) {
				return;
			}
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
