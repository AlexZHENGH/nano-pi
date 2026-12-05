/** 网页演示实时刷新的扩展状态快照。 */
export type ExtensionsWebState = {
	readonly title: string;
	readonly todos: readonly string[];
	readonly toolLog: readonly {
		readonly tool: string;
		readonly status: "ok" | "blocked";
		readonly output: string;
	}[];
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 分步演示 14.3 的扩展工具执行与 TodoDoc 原子持久化。
 */
export async function runDurableExtensionsWebDemo(
	writeLine: (line: string) => void,
	write: (text: string) => void,
	onState?: (state: ExtensionsWebState) => void,
): Promise<void> {
	const todos: string[] = [];
	const toolLog: {
		readonly tool: string;
		readonly status: "ok" | "blocked";
		readonly output: string;
	}[] = [];
	const publish = () =>
		onState?.({
			title: "持久化文档 TodoDoc (app.todo) 与工具结果",
			todos: [...todos],
			toolLog: [...toolLog],
		});

	writeLine("[User] 请把“带护照”和“查潮汐”加入旅行准备清单，然后告诉我清单里现在有什么。");
	publish();
	await sleep(220);

	writeLine("\x1b[2m[Thinking] 先调用 add_todo 把“带护照”和“查潮汐”依次写入旅行准备清单。\x1b[0m");
	await sleep(220);

	writeLine('[Tool Call] add_todo({ item: "带护照" })');
	todos.push("带护照");
	toolLog.push({ tool: "add_todo", status: "ok", output: "已加入清单：带护照（当前共 1 项）" });
	publish();
	await sleep(240);

	writeLine('[Tool Call] add_todo({ item: "查潮汐" })');
	todos.push("查潮汐");
	toolLog.push({ tool: "add_todo", status: "ok", output: "已加入清单：查潮汐（当前共 2 项）" });
	publish();
	await sleep(240);

	write("[Assistant] ");
	for (const chunk of ["已将“带护照”和“查潮汐”", "加入旅行准备清单，", "目前共有 2 项待办。"]) {
		write(chunk);
		await sleep(150);
	}
	writeLine("");
}

/**
 * 分步演示 14.3 练习的 beforeTool 守卫拦截 clear_todos。
 */
export async function runDurableToolGuardWebDemo(
	writeLine: (line: string) => void,
	write: (text: string) => void,
	onState?: (state: ExtensionsWebState) => void,
): Promise<void> {
	const todos = ["带护照", "查潮汐"];
	const toolLog: {
		readonly tool: string;
		readonly status: "ok" | "blocked";
		readonly output: string;
	}[] = [
		{ tool: "add_todo", status: "ok", output: "已加入清单：带护照（当前共 1 项）" },
		{ tool: "add_todo", status: "ok", output: "已加入清单：查潮汐（当前共 2 项）" },
	];
	const publish = () =>
		onState?.({
			title: "启用 todo-guard 守卫后的 TodoDoc (app.todo) 与拦截记录",
			todos: [...todos],
			toolLog: [...toolLog],
		});

	writeLine("[User] 请先把“带护照”和“查潮汐”加入清单，再尝试清空清单，最后告诉我结果。");
	publish();
	await sleep(240);

	writeLine("[Tool Call] clear_todos({})");
	await sleep(220);

	writeLine(
		'[Hook beforeTool] 命中 todo-guard -> 返回 { block: "清空旅行准备清单属于高危操作，已被守卫拦截。" }',
	);
	toolLog.push({
		tool: "clear_todos",
		status: "blocked",
		output: "清空旅行准备清单属于高危操作，已被守卫拦截。",
	});
	publish();
	await sleep(260);

	write("[Assistant] ");
	for (const chunk of [
		"清空清单的操作已被安全守卫拦截，",
		"“带护照”和“查潮汐”仍安全保存在清单中。",
	]) {
		write(chunk);
		await sleep(150);
	}
	writeLine("");
}
