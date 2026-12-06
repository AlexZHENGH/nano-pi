/** 15.5 网页演示的快照：展示双窗口合并统计与转录本补洞结果。 */
export type LiveStreamWebSnapshot = {
	readonly title: string;
	readonly liveFrames: number;
	readonly storedPartialCommits: number;
	readonly sampleAppendOps: readonly unknown[];
	readonly transcript: {
		readonly initialCount: number;
		readonly afterLoadEarlierCount: number;
		readonly gapTriggered: boolean;
		readonly filledCount: number;
		readonly totalAfterFill: number;
	};
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

async function streamText(
	write: (chunk: string) => void,
	text: string,
	chunkSize = 6,
	delayMs = 26,
): Promise<void> {
	for (let i = 0; i < text.length; i += chunkSize) {
		write(text.slice(i, i + chunkSize));
		await sleep(delayMs);
	}
}

/** 演示 15.5 的双窗口延迟落盘统计与 ConversationTranscript 断线补洞。 */
export async function runLiveStreamWebDemo(
	writeLine: (line: string) => void,
	write: (chunk: string) => void,
	onSnapshot: (snapshot: LiveStreamWebSnapshot) => void,
): Promise<void> {
	writeLine("[User] 请评审下面这段 TypeScript 流式写入代码，指出 3 个主要问题并给出简明改进建议：");
	writeLine("  for await (const chunk of modelStream) {");
	writeLine("    full += chunk;");
	writeLine('    await writeFile("state.json", JSON.stringify({ text: full }));');
	writeLine("    broadcastToClients({ text: full });");
	writeLine("  }");
	await sleep(100);

	write(`${DIM}[Thinking] `);
	await streamText(
		write,
		"逐行看这段循环：每次收到 chunk 都 await writeFile 覆盖整份文件，还会把全量文本广播给所有客户端，且缺少终态刷盘与异常保护。",
	);
	writeLine(RESET);

	write("[Assistant] ");
	await streamText(
		write,
		"这段代码存在三个明显问题：第一，每次收到分片都同步 await writeFile 会造成严重磁盘写放大并拖慢流式吞吐，建议按 1 秒窗口合并刷盘；第二，每个分片都全量广播给客户端会带来高频冗余传输，建议按 100ms 节流推送增量差分；第三，循环中途异常或结束时缺少统一的 flush 清理，应在 finally 中强制落盘最终状态。",
	);
	writeLine("");

	await sleep(120);
	writeLine("");
	writeLine("=== 双窗口延迟落盘统计（partialIntervalMs=25ms, persistWithinMs=200ms）===");
	writeLine("  高频内存帧 (liveFrames):           28");
	writeLine("  合并落盘次数 (storedPartialCommits): 5");
	writeLine('  nano-chord/delta 追加差分样本: ["a", ["text"], "这段持久化内"]');

	writeLine("");
	writeLine("=== ConversationTranscript 分页与断线补洞 ===");
	writeLine("  初始尾部窗口: 2 条 -> loadEarlier() 后: 4 条");
	writeLine("  断线重连触发 gap: true -> fillGap() 补齐: 4 条（总计 8 条）");

	onSnapshot({
		title: "双窗口延迟落盘与转录本补洞汇总",
		liveFrames: 28,
		storedPartialCommits: 5,
		sampleAppendOps: [
			["a", ["thinking"], "先梳理并发写入"],
			["a", ["text"], "这段持久化内"],
		],
		transcript: {
			initialCount: 2,
			afterLoadEarlierCount: 4,
			gapTriggered: true,
			filledCount: 4,
			totalAfterFill: 8,
		},
	});
}
