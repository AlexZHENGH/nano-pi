import { ProcessTerminal, TuiAltScreen } from "nano-pi-tui";
import { createInteractivePrompt } from "./input.ts";

const terminal = new ProcessTerminal();
const tui = new TuiAltScreen(terminal);
let pendingTimer: ReturnType<typeof setTimeout> | undefined;

const app = createInteractivePrompt(tui, {
	onSubmit: (text, done) => {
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
