import {
	LIVE_STREAM_DEMO_PROMPT,
	runLiveStreamDemo,
	runTranscriptResumeExercise,
} from "./live-stream.ts";

// 解析可选的 --live 参数：默认离线流式 Faux，传入 --live 时连接 .env 中配置的真实模型
const live = process.argv.includes("--live");

console.log(
	`=== 示范：实时流式输出与延迟落盘（模式：${live ? "live" : "faux"}）===`,
);
console.log(`[User] ${LIVE_STREAM_DEMO_PROMPT}`);

let thinkingStarted = false;
let textStarted = false;

const result = await runLiveStreamDemo({
	live,
	// 若模型输出思考块，以弱化灰色实时打印 [Thinking]
	onThinkingDelta(delta) {
		if (!thinkingStarted) {
			thinkingStarted = true;
			process.stdout.write("\x1b[2m[Thinking] ");
		}
		process.stdout.write(delta);
	},
	// 每收到一帧正文增量，当场把新增文字追加到屏幕
	onTextDelta(delta) {
		if (!textStarted) {
			textStarted = true;
			if (thinkingStarted) {
				process.stdout.write("\x1b[0m\n");
			}
			process.stdout.write("[Assistant] ");
		}
		process.stdout.write(delta);
	},
});

if (thinkingStarted && !textStarted) {
	process.stdout.write("\x1b[0m");
}

process.stdout.write("\n---\n");
console.log(
	`UI 实时收到的 pi.live 流式帧数：思考 ${result.liveThinkingPartials.length} 帧 / 正文 ${result.livePartials.length} 帧`,
);
console.log(
	`Storage 定期合并落盘的流式进度次数：${result.storedPartialCommits}`,
);
console.log("Storage 实际落盘记录：");
for (const commit of result.storedCommits) {
	console.log(
		`  seq=${commit.seq} ${commit.changes.join(" | ")} (hasLivePartial=${commit.hasLivePartial})`,
	);
}

console.log("\n=== 练习：ConversationTranscript 历史翻页与断线补洞 ===");
const resume = await runTranscriptResumeExercise({ live });
console.log(`首次小窗口命中 earlier 占位项：${resume.sawEarlierMarker}`);
console.log(`断线重连后命中 gap 缺口项：${resume.sawGapAfterReconnect}`);
console.log(
	`补齐后客户端条目数：${resume.finalEntryCount} | 是否仍有残留缺口：${resume.hasRemainingGapOrEarlier}`,
);
