/** 等待指定毫秒数，模拟终端演示中的步骤节奏。 */
function pause(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 演示 10.3 的持久化文档写入、宿主关闭与重建恢复流程。
 */
export async function runChordStoreRecoveryDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine("$ store1 = await openStore(sqliteBackend(openNodeSqliteDatabase('demo.db')))");
	await pause(180);
	writeLine("  host1 启动并加载 Notebook（persist: true）");
	await pause(200);

	writeLine('$ await notebook.write({ id: "groceries", body: "燕麦奶", tag: "home" })');
	writeLine('$ await notebook.write({ id: "standup", body: "演示 SQLite Store", tag: "work" })');
	await pause(220);
	writeLine('  host1 tags => ["home", "work"]（已随事务提交落盘）');
	await pause(240);

	writeLine("$ await host1.close(); await store1.close()  # 模拟进程退出");
	await pause(240);
	writeLine("  首个宿主已彻底销毁。");
	await pause(220);

	writeLine("$ store2 = await openStore(sqliteBackend(openNodeSqliteDatabase('demo.db')))");
	await pause(200);
	writeLine("  host2 挂接同一 SQLite 文件，自动加载持久化文档：");
	writeLine('  restoredTags          => ["home", "work"]');
	writeLine('  restoredNote(standup) => "演示 SQLite Store"');
}

/**
 * 演示 10.3 的 SQLite 结构化表原子更新、条件批量更新与不透明游标分页。
 */
export async function runChordStoreTableDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine("$ 写入 5 条 Edits 记录（e0..e4，交替属于 src/a.ts 与 src/b.ts）");
	await pause(200);
	writeLine("  tx.put(edits, row) x 5 => 提交完成");
	await pause(220);

	writeLine('$ await history.hit("e1"); await history.hit("e1")');
	await pause(180);
	writeLine("  tx.update(edits, { id: 'e1' }, e => ({ hits: add(e.hits, 1) }))");
	writeLine("  e1.hits => 2");
	await pause(220);

	writeLine('$ await history.finish("src/a")');
	await pause(180);
	writeLine("  tx.updateWhere(edits, e => prefix(e.path, 'src/a'), { done: true })");
	writeLine("  finishedCount => 3（e0, e2, e4 已完成）");
	await pause(240);

	writeLine("$ page1 = await history.open({})  # 按 at 降序，每页 1 条");
	await pause(180);
	writeLine('  page1 => { ids: ["e3"], next: "<cursor>" }');
	await pause(200);

	writeLine("$ page2 = await history.open({ after: page1.next })");
	await pause(180);
	writeLine('  page2 => { ids: ["e1"] }');
}
