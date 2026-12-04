/** Chord 文档与差分引擎支持的纯 JSON 值类型。 */
export type JsonValue =
	| null
	| boolean
	| number
	| string
	| JsonValue[]
	| { [key: string]: JsonValue };

/** JSON 路径中的单个段：对象属性名或数组下标。 */
export type Seg = string | number;

/** 从根节点出发的路径（空数组表示根节点本身）。 */
export type Path = readonly Seg[];

/** 至少包含一个段的非空路径（`s` / `d` / `a` 禁止直接作用于根节点）。 */
export type NonEmptyPath = readonly [Seg, ...Seg[]];

/**
 * 紧凑元组形式的最小 JSON 差分操作集。
 *
 * 与官方 `@earendil-works/chord/delta` 相比，保留 5 种核心操作：
 * - `["r", value]`：整体替换根节点
 * - `["s", path, value]`：在非空路径设置新值
 * - `["d", path]`：删除非空路径上的对象属性
 * - `["a", path, suffix]`：向已有字符串末尾追加增量后缀（流式输出核心优化）
 * - `["p", path, index, deleteCount, items]`：对数组执行原地 splice
 *
 * 省略了网络传输层的路径字典压缩（`WireOp` / `#`）、字符串截断 `t` 与数组重排 `m`。
 */
export type Op =
	| readonly ["r", JsonValue]
	| readonly ["s", NonEmptyPath, JsonValue]
	| readonly ["d", NonEmptyPath]
	| readonly ["a", NonEmptyPath, string]
	| readonly ["p", Path, number, number, JsonValue[]];

/** 禁止出现在差分路径中的原型链保留键名，用于防止原型污染攻击。 */
export const RESERVED_SEGMENTS: ReadonlySet<string> = new Set([
	"__proto__",
	"constructor",
	"prototype",
]);

/** 当差分路径包含原型链保留段时抛出的安全异常。 */
export class UnsafePathError extends Error {
	readonly segment: Seg;

	constructor(segment: Seg) {
		super(`不安全的差分路径段：${String(segment)}`);
		this.name = "UnsafePathError";
		this.segment = segment;
	}
}

/** 校验整条路径不包含原型链保留键名。 */
export function assertSafePath(path: Path): void {
	for (const segment of path) {
		if (typeof segment === "string" && RESERVED_SEGMENTS.has(segment)) {
			throw new UnsafePathError(segment);
		}
	}
}

/** 一次 `prepare()` 产出的待采纳修订包。 */
export type Prepared<T extends JsonValue> = {
	/** 本次修改所基于的原始不可变修订。 */
	readonly base: T;
	/** 重放 `ops` 后得到的下一版不可变修订。 */
	readonly next: T;
	/** 从 `base` 变迁到 `next` 的最小操作序列。 */
	readonly ops: readonly Op[];
};

/** 进行中的草稿变更句柄。 */
export type Change<T extends JsonValue> = {
	/** 可直接修改的草稿对象；调用 `prepare()` 后不应再修改。 */
	state: T;
	/** 计算最小差分并封装为不可变 `Prepared` 修订包。 */
	prepare(): Prepared<T>;
};

/** 不可变 JSON 修订追踪器。 */
export type Tracker<T extends JsonValue> = {
	/** 当前已采纳的最新不可变修订。 */
	readonly value: T;
	/** 基于当前修订开启一次草稿变更。 */
	beginChange(): Change<T>;
	/** 校验 `prepared.base === tracker.value` 后采纳新修订，否则拒绝过期提交。 */
	adopt(prepared: Prepared<T>): void;
};

/** 判断值是否为普通 JSON 对象（非 `null` 且非数组）。 */
export function isPlainObject(value: JsonValue): value is { [key: string]: JsonValue } {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 递归比较两份 JSON 值，计算从 `prev` 变迁到 `next` 的最小 `Op[]` 序列。
 *
 * 规则：
 * 1. `Object.is(prev, next)` 直接返回 `[]`；
 * 2. 若两者均为字符串且 `path.length > 0` 且 `next.startsWith(prev)`，产出字符串追加 `["a", nonEmptyPath, suffix]`；
 * 3. 若两者均为数组，先计算最长公共前缀与最长公共后缀，对中间差异段产出单条 `["p", path, start, deleteCount, inserted]`；
 * 4. 若两者均为普通对象，先对已移除的键产出 `["d", [...path, key]]`，再对新增或变更的键递归/设值；
 * 5. 其余情况（类型变化或原始值变化）：根节点产出 `["r", structuredClone(next)]`，非根节点产出 `["s", nonEmptyPath, structuredClone(next)]`。
 */
/** 深度比较两个 JSON 值是否结构相等（供数组公共前后缀对齐使用）。 */
function jsonEqual(a: JsonValue, b: JsonValue): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== typeof b || a === null || b === null) return false;
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) {
			if (!jsonEqual(a[i], b[i])) return false;
		}
		return true;
	}
	if (isPlainObject(a) && isPlainObject(b)) {
		const keysA = Object.keys(a);
		const keysB = Object.keys(b);
		if (keysA.length !== keysB.length) return false;
		for (const key of keysA) {
			if (!Object.hasOwn(b, key) || !jsonEqual(a[key], b[key])) return false;
		}
		return true;
	}
	return false;
}

/**
 * 按路径结构共享地更新或删除目标节点：仅浅拷贝经过的父容器，兄弟子树保持原引用。
 */
function updateAtPath(
	root: JsonValue | undefined,
	path: Path,
	updater: (current: JsonValue | undefined) => JsonValue,
): JsonValue {
	if (path.length === 0) return updater(root);
	const [head, ...rest] = path;
	if (Array.isArray(root)) {
		const copy = root.slice();
		copy[head as number] = updateAtPath(root[head as number], rest, updater);
		return copy;
	}
	const objCopy: Record<string, JsonValue> =
		root !== undefined && isPlainObject(root) ? { ...root } : {};
	objCopy[String(head)] = updateAtPath(objCopy[String(head)], rest, updater);
	return objCopy;
}

/**
 * 按非空路径结构共享地删除对象属性。
 */
function deleteAtPath(root: JsonValue | undefined, path: Path): JsonValue {
	if (path.length === 1) {
		const objCopy: Record<string, JsonValue> =
			root !== undefined && isPlainObject(root) ? { ...root } : {};
		delete objCopy[String(path[0])];
		return objCopy;
	}
	const [head, ...rest] = path;
	if (Array.isArray(root)) {
		const copy = root.slice();
		copy[head as number] = deleteAtPath(root[head as number], rest);
		return copy;
	}
	const objCopy: Record<string, JsonValue> =
		root !== undefined && isPlainObject(root) ? { ...root } : {};
	objCopy[String(head)] = deleteAtPath(objCopy[String(head)], rest);
	return objCopy;
}

export function diffValues(prev: JsonValue, next: JsonValue, path: Path = []): Op[] {
	if (Object.is(prev, next)) return [];

	// 字符串前缀扩展：直接产出最小追加操作 ["a", path, suffix]。
	if (
		typeof prev === "string" &&
		typeof next === "string" &&
		path.length > 0 &&
		next.startsWith(prev)
	) {
		return [["a", path as NonEmptyPath, next.slice(prev.length)]];
	}

	// 数组对比：剥离最长公共前缀与后缀，对中间差异段产出单条 splice。
	if (Array.isArray(prev) && Array.isArray(next)) {
		let start = 0;
		const minLen = Math.min(prev.length, next.length);
		while (start < minLen && jsonEqual(prev[start], next[start])) {
			start += 1;
		}
		let suffix = 0;
		while (
			suffix < minLen - start &&
			jsonEqual(prev[prev.length - 1 - suffix], next[next.length - 1 - suffix])
		) {
			suffix += 1;
		}
		const deleteCount = prev.length - start - suffix;
		const inserted = next.slice(start, next.length - suffix).map((item) => structuredClone(item));
		if (deleteCount === 0 && inserted.length === 0) return [];
		return [["p", [...path], start, deleteCount, inserted]];
	}

	// 普通对象对比：先删除已移除的键，再递归处理共有键与新增键。
	if (isPlainObject(prev) && isPlainObject(next)) {
		const ops: Op[] = [];
		for (const key of Object.keys(prev)) {
			if (!Object.hasOwn(next, key)) {
				ops.push(["d", [...path, key] as unknown as NonEmptyPath]);
			}
		}
		for (const key of Object.keys(next)) {
			const nextPath = [...path, key] as unknown as NonEmptyPath;
			if (!Object.hasOwn(prev, key)) {
				ops.push(["s", nextPath, structuredClone(next[key])]);
			} else {
				ops.push(...diffValues(prev[key], next[key], nextPath));
			}
		}
		return ops;
	}

	// 原始值变化或容器类型变化：根节点用 r，非根节点用 s。
	if (path.length === 0) {
		return [["r", structuredClone(next)]];
	}
	return [["s", path as NonEmptyPath, structuredClone(next)]];
}

/**
 * 在不修改 `target` 及未变更子树的前提下，依次重放 `ops` 并返回新修订（结构共享）。
 *
 * 要求：
 * - 对每条带路径的 `op` 先调用 `assertSafePath()` 防止原型污染；
 * - 仅浅拷贝变更路径上的父容器，未触及的兄弟对象/数组必须保持原始引用（`===`）；
 * - 正确处理 `r`、`s`、`d`、`a`、`p` 五种操作。
 */
export function applyImmutable<T extends JsonValue>(target: T | undefined, ops: readonly Op[]): T {
	let current: JsonValue | undefined = target;

	for (const op of ops) {
		switch (op[0]) {
			case "r": {
				current = structuredClone(op[1]);
				break;
			}
			case "s": {
				assertSafePath(op[1]);
				const value = structuredClone(op[2]);
				current = updateAtPath(current, op[1], () => value);
				break;
			}
			case "d": {
				assertSafePath(op[1]);
				current = deleteAtPath(current, op[1]);
				break;
			}
			case "a": {
				assertSafePath(op[1]);
				const suffix = op[2];
				current = updateAtPath(current, op[1], (prev) => {
					if (typeof prev !== "string") {
						throw new Error("a 操作的目标路径必须是字符串");
					}
					return prev + suffix;
				});
				break;
			}
			case "p": {
				assertSafePath(op[1]);
				const [, path, index, deleteCount, items] = op;
				current = updateAtPath(current, path, (prev) => {
					if (!Array.isArray(prev)) {
						throw new Error("p 操作的目标路径必须是数组");
					}
					const copy = prev.slice();
					copy.splice(index, deleteCount, ...items.map((item) => structuredClone(item)));
					return copy;
				});
				break;
			}
		}
	}

	return current as T;
}

/**
 * 创建一个不可变 JSON 差分追踪器。
 *
 * 每次 `beginChange()` 基于当前修订深拷贝一份草稿；`prepare()` 通过 `diffValues()`
 * 产出最小 `Op[]` 并用 `applyImmutable()` 构造结构共享的 `next`；`adopt()` 校验基准一致后原子切换根引用。
 */
export function track<T extends JsonValue>(initial: T): Tracker<T> {
	let current: T = structuredClone(initial);

	return {
		get value(): T {
			return current;
		},

		beginChange(): Change<T> {
			const base = current;
			const draft = structuredClone(base);
			let prepared = false;

			return {
				state: draft,
				prepare(): Prepared<T> {
					if (prepared) {
						throw new Error("Change 已经调用过 prepare()，不能重复准备");
					}
					prepared = true;
					const ops = diffValues(base, this.state);
					const next = ops.length === 0 ? base : applyImmutable<T>(base, ops);
					return { base, next, ops };
				},
			};
		},

		adopt(prepared: Prepared<T>): void {
			if (prepared.base !== current) {
				throw new Error("差分修订已过期：base 与当前最新修订不一致");
			}
			current = prepared.next;
		},
	};
}
