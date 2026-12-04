/** 等待指定毫秒数，模拟终端演示中的步骤节奏。 */
function pause(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 演示 10.4 的远程身份视图：memoryLinkPair 盖章 Principal、ticks 权限裁剪与跨链接自动同步。
 */
export async function runChordRemoteViewDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine("$ server.accept(ownerUp, { principal: { kind: 'owner' } })");
	writeLine("$ server.accept(guestUp, { principal: { kind: 'guest', session: 'S1' } })");
	await pause(200);
	writeLine("  两条 memoryLinkPair 链接已建立，服务端为各自盖上调用方身份。");
	await pause(220);

	writeLine("$ ownerNotes = await ownerHost.get(Notes, { session: 'S1' })");
	writeLine("$ guestNotes = await guestHost.get(Notes, { session: 'S1' })");
	await pause(200);
	writeLine('  owner.granted => ["author"]（可访问 authored 与 add）');
	writeLine("  guest.granted => []        （guest.add === undefined）");
	await pause(240);

	writeLine('$ await ownerNotes.add({ text: "hello chord" })');
	await pause(200);
	writeLine("  服务端 NoteStore 提交事务并自动通过 Link 推送 Delta Op：");
	writeLine('  guest.notes.value => [{ "text": "hello chord" }]（已脱敏，不含 author）');
}

/**
 * 演示 10.4 的作业（Job）：幂等 key 去重、concurrency: 1 拒绝并发与 abort 中止收尾。
 */
export async function runChordJobSandwichDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine('$ id1 = await runner.runCommand({ command: "test", steps: 3, requestId: "req-1" })');
	writeLine('$ id2 = await runner.runCommand({ command: "test", steps: 3, requestId: "req-1" })');
	await pause(200);
	writeLine("  幂等去重 => id1 === id2（重复请求复用同一个作业实例）");
	await pause(220);

	writeLine('$ await runner.runCommand({ command: "lint", steps: 1, requestId: "req-2" })');
	await pause(180);
	writeLine("  [Refused] concurrency: 1 拒绝并发启动第二个任务。");
	await pause(240);

	writeLine("  test 任务完成 => finish 事务写入：test: done (3 steps)");
	await pause(240);

	writeLine(
		'$ longId = await runner.runCommand({ command: "watch", steps: 20, requestId: "req-3" })',
	);
	await pause(180);
	writeLine("$ await runner.abortCommand({ id: longId })");
	await pause(220);
	writeLine("  run() 在下一次 sleep 处中断，finally 刷出最新输出；");
	writeLine("  finish 事务写入：watch: aborted (2 steps)");
}
