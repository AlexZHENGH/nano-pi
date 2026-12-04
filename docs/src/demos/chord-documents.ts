/** 等待指定毫秒数，模拟终端演示中的步骤节奏。 */
function pause(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 演示 10.2 的事务写入、抛错回滚与 mapShared 增量派生。
 */
export async function runChordDocumentsTxDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine('$ await board.add({ text: "学习 Chord 文档事务", note: "重点看回滚" })');
	await pause(200);
	writeLine("  tx commit => todos.items[0], notes['1'] 原子写入成功（id = 1）");
	await pause(240);

	writeLine('$ await board.add({ text: "理解 Delta 差分" })');
	await pause(180);
	writeLine("  tx commit => todos.items[1] 写入成功（id = 2）");
	await pause(240);

	writeLine('$ await board.add({ text: "   ", note: "不应写入" })');
	await pause(220);
	writeLine("  [Error] 待办标题不能为空");
	writeLine("  tx rollback => todos.next 与 items 均回滚，count 仍为 2");
	await pause(260);

	writeLine("$ board.titles.value  # 首次读取派生视图");
	await pause(200);
	writeLine("  mapShared 计算：学习 Chord 文档事务");
	writeLine("  mapShared 计算：理解 Delta 差分");
	writeLine('  => ["#1 学习 Chord 文档事", "#2 理解 Delta 差分"]');
	await pause(260);

	writeLine('$ await board.add({ text: "掌握 Watch 监听" }); board.titles.value');
	await pause(200);
	writeLine("  mapShared 计算：掌握 Watch 监听（前两条未重算）");
	writeLine('  => ["#1 学习 Chord 文档事", "#2 理解 Delta 差分", "#3 掌握 Watch 监听"]');
}

/**
 * 演示 10.2 的 Watch 增量帧、慢监听器背压折叠以及 applyImmutable 重放。
 */
export async function runChordDocumentsDeltaDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine("$ const watch = await board.todos.watch(watchCtx)");
	await pause(180);
	writeLine('  acquired snapshot => { "items": [], "next": 1 }');
	await pause(220);

	writeLine('$ await board.add({ text: "学习 Chord 文档事务" })');
	await pause(200);
	writeLine(
		'  fast watch ops => [["s",["next"],2],["p",["items"],0,0,[{"id":1,"text":"学习 Chord 文档事务"}]]]',
	);
	writeLine("  slow watch     => 收到第 1 帧，进入 25ms 处理中…");
	await pause(260);

	writeLine("$ 连续两次 board.add(...)（慢监听器仍在忙碌）");
	await pause(220);
	writeLine("  fast watch     => 依次收到第 2 帧、第 3 帧");
	writeLine("  slow watch     => 忙碌期间的两次提交自动折叠为 1 帧送达");
	await pause(260);

	writeLine("$ applyImmutable(prepared.base, prepared.ops)");
	await pause(180);
	writeLine('  ops => [["a",["output"],"ready\\n"],["s",["count"],1]]');
	writeLine('  replica => { "output": "ready\\n", "count": 1 }');
	await pause(200);

	writeLine("$ cancelWatch(); await watch.closed");
	await pause(160);
	writeLine("  监听已显式关闭，资源释放完成。");
}
