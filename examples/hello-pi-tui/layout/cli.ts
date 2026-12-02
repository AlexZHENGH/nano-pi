import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { buildTranscriptLayout } from "./layout.ts";

const terminal = new ProcessTerminal();
const tui = new TuiAltScreen(terminal);

const layout = buildTranscriptLayout(tui, {
	title: "nano-pi · TuiAltScreen 备用屏布局演示",
	initialStatus: "状态：准备就绪",
});

tui.start();

// 模拟一次带工具卡片的流式对话更新，观察备用屏固定顶栏/底栏与视口内按行差分刷新。
layout.appendMessage("user", "帮我查一下 KB-75 的库存。");
layout.appendToolCard("lookup_stock", '{"sku":"KB-75","quantity":12}');
layout.appendMessage("assistant", "");
layout.setStatus("状态：生成回复中...");

const chunks = ["KB-75 ", "当前库存为 ", "12 件，货源充足。"];
let text = "";

for (const chunk of chunks) {
	await new Promise((resolve) => setTimeout(resolve, 250));
	text += chunk;
	layout.updateAssistantText(text);
}

layout.setStatus("状态：已完成（共 2 条消息，1 次工具调用）");
await new Promise((resolve) => setTimeout(resolve, 400));
tui.stop();
