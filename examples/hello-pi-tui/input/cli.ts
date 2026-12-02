import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { createInteractivePrompt } from "./input.ts";

const terminal = new ProcessTerminal();
const tui = new TuiAltScreen(terminal);
let pendingTimer: ReturnType<typeof setTimeout> | undefined;

const app = createInteractivePrompt(tui, {
	onSubmit: (text, done) => {
		// 模拟一个 1.2 秒的异步任务，运行期间可按 Escape 随时取消。
		pendingTimer = setTimeout(() => {
			pendingTimer = undefined;
			done(`已处理：${text}`);
		}, 1200);
	},
	onCancel: () => {
		if (pendingTimer) {
			clearTimeout(pendingTimer);
			pendingTimer = undefined;
		}
	},
	onExit: () => {
		if (pendingTimer) {
			clearTimeout(pendingTimer);
			pendingTimer = undefined;
		}
		app.dispose();
		process.exit(0);
	},
});

tui.start();
