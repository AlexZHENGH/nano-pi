/** 15.2 网页演示的任务图与巡检报告快照。 */
export type SchedulerWebSnapshot = {
	readonly title: string;
	readonly passed: readonly string[];
	readonly raceWinner: string;
	readonly raceChildStatuses: Readonly<Record<string, string>>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 模拟运行 15.2 工程巡检任务图与镜像竞速级联取消演示。 */
export async function runSchedulerWebDemo(
	writeLine: (line: string) => void,
	onSnapshot: (snapshot: SchedulerWebSnapshot) => void,
): Promise<void> {
	writeLine("=== 工程交付前巡检任务图（watchTaskGraph 实时状态）===");
	await sleep(120);
	writeLine(
		"  release.check[waiting@summarize] -> (format:running, typecheck:running, unit-test:running)",
	);
	await sleep(180);
	writeLine(
		"  release.check[waiting@summarize] -> (format:completed, typecheck:running, unit-test:running)",
	);
	await sleep(180);
	writeLine(
		"  release.check[waiting@summarize] -> (format:completed, typecheck:completed, unit-test:running)",
	);
	await sleep(180);
	writeLine(
		"  release.check[completed@summarize] -> (format:completed, typecheck:completed, unit-test:completed)",
	);

	await sleep(140);
	writeLine("");
	writeLine("=== 巡检汇总报告（v0.15.2）===");
	writeLine("  [PASS] format 通过（耗时 25ms）");
	writeLine("  [PASS] typecheck 通过（耗时 45ms）");
	writeLine("  [PASS] unit-test 通过（耗时 65ms）");

	await sleep(160);
	writeLine("");
	writeLine("=== 镜像竞速（anySettled + 级联取消）===");
	writeLine("  胜出镜像: mirror-fast");
	writeLine("  mirror-fast: completed");
	writeLine("  mirror-slow: cancelled");

	onSnapshot({
		title: "工程巡检与镜像竞速任务图结果",
		passed: [
			"format 通过（耗时 25ms）",
			"typecheck 通过（耗时 45ms）",
			"unit-test 通过（耗时 65ms）",
		],
		raceWinner: "mirror-fast",
		raceChildStatuses: {
			"mirror-fast": "completed",
			"mirror-slow": "cancelled",
		},
	});
}
