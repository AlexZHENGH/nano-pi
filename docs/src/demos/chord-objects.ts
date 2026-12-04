/** 等待指定毫秒数，模拟终端演示中的步骤节奏。 */
function pause(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 演示 10.1 的正常流程：空参数单例立即激活、带参数对象按需激活、同参复用与异参隔离。
 */
export async function runChordObjectsNormalDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine("$ host.load([facet])");
	await pause(180);
	writeLine("  clock: created at load");
	await pause(220);

	writeLine('$ first = await host.get(Greeter, { language: "zh" })');
	await pause(180);
	writeLine("  greeter zh: created");
	writeLine('  first.language.value => "zh"');
	await pause(220);

	writeLine('$ await first.greet({ name: "世界" })');
	await pause(160);
	writeLine('  => "你好，世界"');
	await pause(220);

	writeLine('$ second = await host.get(Greeter, { language: "zh" })');
	await pause(160);
	writeLine("  （复用已有实例，工厂未再次执行）");
	await pause(220);

	writeLine('$ en = await host.get(Greeter, { language: "en" })');
	await pause(180);
	writeLine("  greeter en: created");
	writeLine('  en.greet({ name: "Chord" }) => "Hello, Chord"');
	await pause(220);

	writeLine("$ first.release(); second.release(); en.release(); await host.close()");
	await pause(160);
	writeLine("  所有活引用已释放，宿主已关闭。");
}

/**
 * 演示 10.1 的异常流程：非法入参被合约 Schema 拦截（invalid），以及释放后读取抛出 released。
 */
export async function runChordObjectsErrorDemo(writeLine: (line: string) => void): Promise<void> {
	writeLine("$ host.load([facet])");
	await pause(160);
	writeLine("  clock: created at load");
	await pause(200);

	writeLine('$ first = await host.get(Greeter, { language: "zh" })');
	await pause(180);
	writeLine("  greeter zh: created");
	await pause(220);

	writeLine("$ await first.greet({ name: 42 })");
	await pause(200);
	writeLine("  [ChordError] code: invalid");
	writeLine("  对象边界按合约 Schema 拒绝调用：name 必须为 string。");
	await pause(260);

	writeLine("$ first.release()");
	await pause(180);
	writeLine("  引用计数归零，greeter zh 实例已结束。");
	await pause(220);

	writeLine("$ first.language.value");
	await pause(180);
	writeLine("  [ChordError] code: released");
	writeLine("  无法继续访问已释放的活引用。");
	await pause(260);

	writeLine('$ reopened = await host.get(Greeter, { language: "zh" })');
	await pause(180);
	writeLine("  greeter zh: created（前一个实例已回收，重新激活新实例）");
}
