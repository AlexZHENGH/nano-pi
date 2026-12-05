/** 网页演示实时刷新的内存态与落盘态对比快照。 */
export type LiveStreamWebState = {
	readonly mode: "stream" | "transcript";
	/** 当前在内存中已推送给 UI 的 `pi.live` 流式帧数。 */
	readonly uiFrames: number;
	/** 当前已按 `persistWithinMs` 合并写入 Storage 的流式中间帧次数（远少于 `uiFrames`）。 */
	readonly storedPartialCommits: number;
	/** 当前内存中的 `pi.live.generation.message` 预览文本；流结束后清空。 */
	readonly livePartialText: string;
	/** 已经真正序列化落盘到 Storage 的提交记录。 */
	readonly storedCommits: readonly {
		readonly seq: number;
		readonly changes: readonly string[];
		readonly hasLivePartial: boolean;
	}[];
	/** 仅在断线补洞模式下使用：客户端 `ConversationTranscript` 当前持有的 `items` 概要。 */
	readonly transcriptItems?: readonly string[];
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const THINKING_CHUNKS = [
	"先选夏夜海边三个具象画面：",
	"微咸的海风、",
	"拍岸的浪声和",
	"倒映在水面的银河，各用一句收束。",
];

const STREAM_CHUNKS = [
	"夏夜的海风带着淡淡的咸味，",
	"轻轻拂过温热的沙滩。",
	"远处的海浪一阵阵拍打礁石，",
	"像低沉而规律的催眠曲。",
	"抬头望去，银河斜挂在深蓝色的夜空里，",
	"星光洒在起伏的海面上微微闪烁。",
];

/**
 * 实时逐段向终端屏幕流式输出文字，同时通过 `onState` 同步展示内存 `pi.live` 与 Storage 落盘的分离过程。
 */
export async function runDurableLiveStreamWebDemo(
	writeLine: (line: string) => void,
	write: (text: string) => void,
	onState?: (state: LiveStreamWebState) => void,
): Promise<void> {
	const storedCommits: {
		readonly seq: number;
		readonly changes: readonly string[];
		readonly hasLivePartial: boolean;
	}[] = [];

	let storedPartialCommits = 0;

	const publish = (uiFrames: number, livePartialText: string) => {
		onState?.({
			mode: "stream",
			uiFrames,
			storedPartialCommits,
			livePartialText,
			storedCommits: [...storedCommits],
		});
	};

	writeLine("[User] 用三句话描写夏夜海边的风、浪声和星空。");
	storedCommits.push(
		{
			seq: 2,
			changes: [
				'entry(pi.user:"用三句话描写夏夜海边的风、浪声和…")',
				"submission(placed)",
				"task(pi.generation:pending/prepare)",
				"doc(pi.live)",
			],
			hasLivePartial: false,
		},
		{
			seq: 3,
			changes: ["task(pi.generation:running/prepare)"],
			hasLivePartial: false,
		},
		{
			seq: 4,
			changes: ["task(pi.generation:running/request)"],
			hasLivePartial: false,
		},
	);
	publish(0, "");
	await sleep(180);

	write("\x1b[2m[Thinking] ");
	let frameCount = 0;
	let partialText = "";
	for (const chunk of THINKING_CHUNKS) {
		frameCount += 1;
		partialText += chunk;
		write(chunk);
		publish(frameCount, `thinking: ${partialText}`);
		await sleep(160);
	}
	// 到达第一个 persistWithinMs 窗口：将前 4 帧思考增量合并为 1 次 Storage 落盘
	storedPartialCommits += 1;
	storedCommits.push({
		seq: 5,
		changes: ["doc(pi.live) [合并前 4 帧思考进度]"],
		hasLivePartial: true,
	});
	publish(frameCount, `thinking: ${partialText}`);
	write("\x1b[0m\r\n[Assistant] ");

	let answerText = "";
	for (let i = 0; i < STREAM_CHUNKS.length; i += 1) {
		const chunk = STREAM_CHUNKS[i];
		frameCount += 1;
		answerText += chunk;
		// 当场逐段追加到终端屏幕，同时更新内存中的 pi.live
		write(chunk);
		// 中途到达下一个 persistWithinMs 窗口时合并刷盘一次，兼顾防丢与低写盘放大
		if (i === 3) {
			storedPartialCommits += 1;
			storedCommits.push({
				seq: 6,
				changes: ["doc(pi.live) [合并 4 帧正文进度]"],
				hasLivePartial: true,
			});
		}
		publish(frameCount, `text: ${answerText}`);
		await sleep(170);
	}

	writeLine("");
	// 生成结束：原子提交 pi.assistant 并清空 pi.live.generation
	storedCommits.push({
		seq: 7,
		changes: [
			'entry(pi.assistant:"夏夜的海风带着淡淡的咸味，轻轻拂…")',
			"submission(done)",
			"task(pi.generation:terminal/completed)",
			"doc(pi.live)",
			"doc(pi.usage)",
		],
		hasLivePartial: false,
	});
	publish(frameCount, "");

	writeLine("---");
	writeLine(
		`UI 实时流式帧数：思考 ${THINKING_CHUNKS.length} 帧 / 正文 ${STREAM_CHUNKS.length} 帧 | Storage 定期合并落盘：${storedPartialCommits} 次`,
	);
}

/**
 * 分步演示 `ConversationTranscript` 的历史翻页、断线重连与缺口补齐。
 */
export async function runDurableTranscriptResumeWebDemo(
	writeLine: (line: string) => void,
	onState?: (state: LiveStreamWebState) => void,
): Promise<void> {
	const publish = (items: readonly string[]) => {
		onState?.({
			mode: "transcript",
			uiFrames: 0,
			storedPartialCommits: 0,
			livePartialText: "",
			storedCommits: [],
			transcriptItems: items,
		});
	};

	writeLine("=== ConversationTranscript 历史翻页与断线补洞 ===");
	await sleep(160);

	writeLine("[1] 小窗口 { min: 2, max: 3 } 首次 merge -> 拿到最新 2 条 + earlier 占位项");
	publish(["[earlier]", "entry#3 (user)", "entry#4 (assistant)"]);
	await sleep(320);

	writeLine("[2] 调用 loadEarlier() -> 拉取更早 2 条历史，客户端集齐前 4 条");
	publish(["entry#1 (user)", "entry#2 (assistant)", "entry#3 (user)", "entry#4 (assistant)"]);
	await sleep(320);

	writeLine("[3] 模拟断线：停止 watch1，服务端继续完成第 3、4 轮（新增 entry#5 ~ entry#8）");
	await sleep(320);

	writeLine("[4] 用 transcript.resume 重连 watch2 -> 超出窗口上限，merge 自动插入 gap 缺口");
	publish([
		"entry#1 (user)",
		"entry#2 (assistant)",
		"entry#3 (user)",
		"entry#4 (assistant)",
		"[gap: entry#4 .. entry#7]",
		"entry#7 (user)",
		"entry#8 (assistant)",
	]);
	await sleep(360);

	writeLine("[5] 调用 fillGap() 补齐缺口 -> 集齐全部 8 条条目，无残留 gap / earlier");
	publish([
		"entry#1 (user)",
		"entry#2 (assistant)",
		"entry#3 (user)",
		"entry#4 (assistant)",
		"entry#5 (user)",
		"entry#6 (assistant)",
		"entry#7 (user)",
		"entry#8 (assistant)",
	]);
}
