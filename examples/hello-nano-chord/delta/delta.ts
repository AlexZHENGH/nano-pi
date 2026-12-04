import { applyImmutable, type Op, track } from "nano-chord/delta";

/** 11.2 差分追踪演示的状态结构。 */
export type StreamDocState = {
	output: string;
	count: number;
	items: Array<{ id: number; text: string }>;
	meta: { owner: string; tag?: string };
	unchanged: { version: number };
};

/** 11.2 差分追踪演示的结构化运行结果。 */
export type DeltaDemoResult = {
	ops: readonly Op[];
	next: StreamDocState;
	replica: StreamDocState;
	sharedUnchangedRef: boolean;
};

/**
 * 运行 `nano-chord/delta` 对照示例，验证字符串追加、数组 splice、字段增删与结构共享。
 */
export function runDeltaDemo(): DeltaDemoResult {
	const tracker = track<StreamDocState>({
		output: "hello",
		count: 0,
		items: [{ id: 1, text: "first" }],
		meta: { owner: "alice", tag: "draft" },
		unchanged: { version: 1 },
	});

	const baseUnchanged = tracker.value.unchanged;
	const change = tracker.beginChange();
	change.state.output += " world\n";
	change.state.count = 1;
	change.state.items.push({ id: 2, text: "second" });
	delete change.state.meta.tag;

	const prepared = change.prepare();
	tracker.adopt(prepared);

	const replica = applyImmutable(prepared.base, prepared.ops);
	const sharedUnchangedRef = replica.unchanged === baseUnchanged;

	return {
		ops: prepared.ops,
		next: tracker.value,
		replica,
		sharedUnchangedRef,
	};
}
