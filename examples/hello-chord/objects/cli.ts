import { runObjectsDemo, runProfileExercise } from "./objects.ts";

/** 运行 10.1 本地终端示例，依次打印 Clock/Greeter 示范结果与 Profile 练习进度。 */
async function main() {
	const demo = await runObjectsDemo();

	console.log("=== 示范流程（Clock + Greeter）===");
	for (const event of demo.events) {
		console.log(`- ${event}`);
	}
	console.log(`clock.started: ${demo.clockStarted}`);
	console.log(`greeter.language: ${demo.language}`);
	console.log(`greeter.greet: ${demo.greeting}`);
	console.log(`sameInstance: ${demo.sameInstance}`);
	console.log(`invalidErrorCode: ${demo.invalidErrorCode}`);
	console.log(`releasedErrorCode: ${demo.releasedErrorCode}`);

	const exercise = await runProfileExercise();
	console.log("\n=== 练习流程（Profile）===");
	console.log(`profile.role: ${exercise.role || "(未完成 TODO)"}`);
	console.log(`profile.badge: ${exercise.badge || "(未完成 TODO)"}`);
	console.log(`sameInstance: ${exercise.sameInstance}`);
	console.log(`invalidErrorCode: ${exercise.invalidErrorCode || "(未捕获)"}`);
	console.log(`releasedErrorCode: ${exercise.releasedErrorCode || "(未捕获)"}`);
}

await main();
