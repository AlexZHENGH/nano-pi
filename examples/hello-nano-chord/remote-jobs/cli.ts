import { runRemoteJobsDemo } from "./remote-jobs.ts";

try {
	const result = await runRemoteJobsDemo();
	console.log("=== nano-chord 跨进程链接、身份视图与作业对照 ===");
	console.log("owner 授予权限:", JSON.stringify(result.ownerGranted));
	console.log("guest 授予权限:", JSON.stringify(result.guestGranted));
	console.log("guest 能否调用 add:", result.guestCanAdd);
	console.log("guest 同步到的脱敏笔记:", JSON.stringify(result.guestNotes));
	console.log("幂等 key 去重命中:", result.dedupedSameId);
	console.log("超出 concurrency: 1 拒绝:", result.secondRefused);
	console.log("finish 事务收尾日志:", JSON.stringify(result.shellEntries));
} catch (error) {
	console.log(
		"尚未完成实现：",
		error instanceof Error ? error.message : String(error),
	);
	console.log(
		"请先补全 packages/nano-chord/src/link.ts 与 jobs.ts 中的 TODO。",
	);
}
