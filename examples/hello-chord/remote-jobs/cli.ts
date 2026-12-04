import { runRemoteBuildExercise, runRemoteJobsDemo } from "./remote-jobs.ts";

/** 运行 10.4 本地终端示例，依次打印 Notes/ShellJob 示范与 BuildRunner 练习进度。 */
async function main() {
	const demo = await runRemoteJobsDemo();

	console.log("=== 示范流程（远程身份视图 + 作业）===");
	console.log(`ownerGranted: ${JSON.stringify(demo.ownerGranted)}`);
	console.log(`guestGranted: ${JSON.stringify(demo.guestGranted)}`);
	console.log(`guestCanAdd: ${demo.guestCanAdd}`);
	console.log(`guestNotes: ${JSON.stringify(demo.guestNotes)}`);
	console.log(`dedupedSameId: ${demo.dedupedSameId}`);
	console.log(`secondRefused: ${demo.secondRefused}`);
	console.log(`shellEntries: ${JSON.stringify(demo.shellEntries)}`);

	const exercise = await runRemoteBuildExercise();
	console.log("\n=== 练习流程（BuildRunner）===");
	console.log(`guestCanTrigger: ${exercise.guestCanTrigger}`);
	console.log(`dedupedSameId: ${exercise.dedupedSameId}`);
	console.log(
		`guestLogs: ${exercise.guestLogs.length > 0 ? JSON.stringify(exercise.guestLogs) : "(未完成 TODO)"}`,
	);
}

await main();
