import { ProcessTerminal, TuiAltScreen } from "nano-pi-tui";
import { buildTranscriptLayout } from "./layout.ts";

const terminal = new ProcessTerminal();
const tui = new TuiAltScreen(terminal);

const layout = buildTranscriptLayout(tui, {
	title: "nano-pi-tui · 自研备用屏差分渲染演示",
	initialStatus: "状态：准备流式刷新...",
});

tui.start();
layout.appendMessage("user", "查一下 KB-75 的库存，并简短介绍一下。");
layout.appendToolCard("lookup_stock", "KB-75 -> 12 件");
layout.appendMessage("assistant", "");

const chunks = [
	"KB-75 当前库存为 12 件，",
	"这把 75% 配列机械键盘支持热插拔，",
	"现在下单即可当日发货。",
];

let buffer = "";
let index = 0;

const timer = setInterval(() => {
	if (index < chunks.length) {
		buffer += chunks[index];
		index += 1;
		layout.updateAssistantText(buffer);
		layout.setStatus(`状态：流式输出中 (${index}/${chunks.length})`);
		return;
	}
	clearInterval(timer);
	layout.setStatus("状态：完成（1.2 秒后自动退出备用屏）");
	setTimeout(() => {
		tui.stop();
		process.exit(0);
	}, 1200);
}, 500);
