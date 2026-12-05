import { join, relative } from "node:path";
import { runBusyControlExercise, runSqliteRecoveryDemo } from "./recovery.ts";

const live = process.argv.includes("--live");
const repoRoot = join(import.meta.dirname, "../../..");
const dbPath = join(import.meta.dirname, "../output/session.sqlite");

const recovery = await runSqliteRecoveryDemo({ live, dbPath });

console.log(`=== 示范：SQLite 持久化与重启恢复（模式：${recovery.mode}）===`);
console.log(`SQLite 文件已保留在：${relative(repoRoot, recovery.dbPath)}`);
console.log(
	`只读检查（重开前）：挂起任务 ${recovery.pendingTasksBeforeResume} 个 | 未结算提交 ${recovery.pendingSubmissionsBeforeResume} 条`,
);
console.log(`相同 requestId 幂等去重：${recovery.deduplicatedSameId}`);
console.log(`[重启后回答] ${recovery.resumedAnswer}`);
console.log(`磁盘转录本总条目数：${recovery.totalEntries}`);

console.log("\n=== 练习：忙碌对话控制（reject / steer / abort）与 reset ===");
const control = await runBusyControlExercise();
console.log(`whenBusy="reject" 命中 ConversationBusy：${control.rejectedBusy}`);
console.log(`排队提交撤回结果：${control.withdrawStatus}`);
console.log(`[Steer 引导回答] ${control.steerAnswer}`);
console.log(
	`reset() 后上下文头：${control.resetHeadKind} | 活跃上下文条目数：${control.activeEntryCount} | 历史转录本总条目数：${control.totalHistoryEntries}`,
);
