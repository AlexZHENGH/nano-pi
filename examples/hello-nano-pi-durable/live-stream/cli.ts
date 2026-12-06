import { LIVE_STREAM_REVIEW_PROMPT, runLiveStreamDemo } from "./live-stream.ts";

const live = process.argv.includes("--live");
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

console.log(
	`=== 15.5 实时流式与延迟落盘演示（模式：${live ? "live" : "scripted"}）===`,
);
console.log(`[User]\n${LIVE_STREAM_REVIEW_PROMPT}`);

let printedThinking = "";
let printedText = "";
let thinkingHeaderPrinted = false;
let textHeaderPrinted = false;

const result = await runLiveStreamDemo({
	live,
	chunkDelayMs: 22,
	onLiveFrame(frame) {
		if (!frame.state.active) return;
		if (frame.state.thinking.length > printedThinking.length) {
			if (!thinkingHeaderPrinted) {
				thinkingHeaderPrinted = true;
				process.stdout.write(`\n${DIM}[Thinking] `);
			}
			const delta = frame.state.thinking.slice(printedThinking.length);
			printedThinking = frame.state.thinking;
			process.stdout.write(delta);
		}
		if (frame.state.text.length > printedText.length) {
			if (thinkingHeaderPrinted && !textHeaderPrinted) {
				process.stdout.write(`${RESET}\n`);
			}
			if (!textHeaderPrinted) {
				textHeaderPrinted = true;
				process.stdout.write("\n[Assistant] ");
			}
			const delta = frame.state.text.slice(printedText.length);
			printedText = frame.state.text;
			process.stdout.write(delta);
		}
	},
});

if (textHeaderPrinted) {
	process.stdout.write("\n");
} else if (thinkingHeaderPrinted) {
	process.stdout.write(`${RESET}\n`);
}

console.log(
	"\n=== 双窗口延迟落盘统计（partialIntervalMs=25ms, persistWithinMs=200ms）===",
);
console.log(`  高频内存帧 (liveFrames):           ${result.liveFrames}`);
console.log(
	`  合并落盘次数 (storedPartialCommits): ${result.storedPartialCommits}`,
);
console.log("  nano-chord/delta 追加差分样本:");
for (const op of result.sampleAppendOps) {
	console.log(`    ${JSON.stringify(op)}`);
}

console.log("\n=== ConversationTranscript 分页与断线补洞 ===");
console.log(
	`  初始尾部窗口: ${result.transcriptSummary.initialCount} 条 -> loadEarlier() 后: ${result.transcriptSummary.afterLoadEarlierCount} 条`,
);
console.log(
	`  断线重连触发 gap: ${result.transcriptSummary.gapTriggered} -> fillGap() 补齐: ${result.transcriptSummary.filledCount} 条（总计 ${result.transcriptSummary.totalAfterFill} 条）`,
);
