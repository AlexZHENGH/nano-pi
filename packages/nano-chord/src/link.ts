import type { Context } from "./context.ts";
import type { AdmitDecision, RemoteContract } from "./contracts.ts";
import { applyImmutable, type JsonValue, type Op } from "./delta.ts";
import { ChordError } from "./errors.ts";
import {
	createWatchHandle,
	type InternalChangeListener,
	type Watchable,
	type WatchHandle,
} from "./state.ts";

/**
 * 跨宿主 Link 传输的 7 种 JSON 消息帧。
 *
 * 每帧都经 JSON 序列化隔离两端内存对象引用，模拟真实跨进程/跨网络通信边界。
 */
export type LinkFrame =
	| {
			readonly type: "open";
			readonly reqId: number;
			readonly contract: string;
			readonly params: Record<string, unknown>;
	  }
	| {
			readonly type: "open_ok";
			readonly reqId: number;
			readonly handleId: number;
			readonly granted: readonly string[];
			readonly initialState: Record<string, JsonValue>;
	  }
	| {
			readonly type: "call";
			readonly reqId: number;
			readonly handleId: number;
			readonly method: string;
			readonly args: unknown;
	  }
	| {
			readonly type: "call_ok";
			readonly reqId: number;
			readonly result: unknown;
	  }
	| {
			readonly type: "call_err";
			readonly reqId: number;
			readonly code: string;
			readonly message: string;
	  }
	| {
			readonly type: "state_delta";
			readonly handleId: number;
			readonly member: string;
			readonly ops: readonly Op[];
	  }
	| {
			readonly type: "release";
			readonly handleId: number;
	  };

/** 双向异步消息通道的一端。 */
export type Link = {
	/** 发送一帧消息到对端。 */
	send(frame: LinkFrame): void;
	/** 注册消息接收回调，返回取消监听函数。 */
	onMessage(handler: (frame: LinkFrame) => void): () => void;
	/** 关闭通道并通知对端停止投递。 */
	close(): void;
};

/** 客户端本地维护的远程状态槽：支持同步读 `.value`、`watch(ctx)` 与增量重放 `_applyOps()`。 */
export type RemoteStateCell<T extends JsonValue = JsonValue> = Watchable<T> & {
	_applyOps(ops: readonly Op[]): void;
	_getValue(): T;
	_setValue(next: T, ops: readonly Op[]): void;
};

/**
 * 创建一对互联的内存异步双工通道 `[left, right]`。
 *
 * 行为要求：
 * 1. 调用一端的 `send(frame)` 时，若通道未关闭，先用 `JSON.parse(JSON.stringify(frame))`
 *    彻底隔离对象引用，再通过 `queueMicrotask` 异步投递给另一端所有已注册的 `onMessage` 回调；
 * 2. 若在注册回调前对端已发来消息，先缓存在队列中，待首个 `onMessage` 注册时按序冲刷；
 * 3. 调用任一端的 `close()` 后，两端均标记关闭，后续 `send()` 静默忽略。
 */
export function memoryLinkPair(): [Link, Link] {
	// TODO: 实现基于 JSON 序列化隔离与微任务投递的双向内存通道。
	throw new Error("尚未实现 memoryLinkPair()");
}

/**
 * 将服务端经 Link 推送的 `Op[]` 增量重放到客户端状态槽上，并通知本地监听者。
 *
 * 行为要求：
 * 1. 若 `ops.length === 0` 直接返回；
 * 2. 调用 `applyImmutable(cell._getValue(), ops)` 计算结构共享的新快照；
 * 3. 调用 `cell._setValue(next, ops)` 更新当前值并广播给客户端的 `watch()` 订阅者。
 */
export function applyRemoteDelta<T extends JsonValue>(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	cell: RemoteStateCell<T>,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	ops: readonly Op[],
): void {
	// TODO: 使用 applyImmutable() 在客户端重放远程推送的增量操作并通知本地监听者。
	void applyImmutable;
	throw new Error("尚未实现 applyRemoteDelta()");
}

/**
 * 根据远程合约的 `ticks` 定义与 `admit` 决策结果，展开本次准入最终授予的权限集合。
 *
 * 行为要求：
 * 1. 若 `!admitted.allowed`，抛出 `ChordError("denied", ...)`；
 * 2. 否则遍历 `admitted.granted` 中的每个 tick 名：
 *    - 将 tick 名本身加入返回集合；
 *    - 将 `contract.ticks[tick]?.gives` 中列出的所有状态/方法名一并加入返回集合。
 */
export function expandGrantedTicks(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	contract: RemoteContract,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	admitted: AdmitDecision,
): Set<string> {
	// TODO: 校验 admitted.allowed 并将 granted ticks 展开为包含 tick 名与成员名的权限集合。
	void ChordError;
	throw new Error("尚未实现 expandGrantedTicks()");
}

/**
 * 校验客户端发来的远程方法调用是否具备足够权限。
 *
 * 行为要求：
 * 1. 检查 `methodName` 是否出现在 `contract.ticks` 任意一个 tick 的 `gives` 列表中；
 * 2. 若该方法受 tick 保护且不在 `granted` 集合中，抛出 `ChordError("denied", ...)`。
 */
export function assertRemoteMethodAllowed(
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	contract: RemoteContract,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	granted: ReadonlySet<string>,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: 完成 TODO 后删除这一行
	methodName: string,
): void {
	// TODO: 拦截未授权的受保护方法调用。
	throw new Error("尚未实现 assertRemoteMethodAllowed()");
}

/** 判断某个成员名是否受远程合约的任意 `tick` 保护。 */
export function isGatedMember(contract: RemoteContract, memberName: string): boolean {
	for (const tick of Object.values(contract.ticks)) {
		if (tick.gives.includes(memberName)) return true;
	}
	return false;
}

/** 创建客户端侧用于同步远程状态的 `RemoteStateCell`。 */
export function createRemoteStateCell<T extends JsonValue>(initialValue: T): RemoteStateCell<T> {
	let current = initialValue;
	const listeners = new Set<InternalChangeListener<T>>();

	const subscribe = (listener: InternalChangeListener<T>): (() => void) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};

	const cell: RemoteStateCell<T> = {
		get value(): T {
			return current;
		},
		async watch(ctx: Context): Promise<WatchHandle<T>> {
			return createWatchHandle({ getValue: () => current, subscribe }, ctx);
		},
		_subscribe: subscribe,
		_getValue(): T {
			return current;
		},
		_setValue(next: T, ops: readonly Op[]): void {
			current = next;
			if (ops.length === 0) return;
			for (const listener of Array.from(listeners)) {
				listener(current, ops);
			}
		},
		_applyOps(ops: readonly Op[]): void {
			applyRemoteDelta(cell, ops);
		},
	};

	return cell;
}
