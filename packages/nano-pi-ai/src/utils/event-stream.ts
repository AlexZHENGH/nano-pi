import type {
	AssistantMessage,
	AssistantMessageEvent,
	AssistantMessageStream,
	Model,
} from "../types.ts";

/**
 * 双栈实现的先进先出队列（与官方 pi-ai 一致）：
 * - 入队直接 `incoming.push()`，时间复杂度为 O(1)；
 * - 出队优先执行 `outgoing.pop()`；仅当 `outgoing` 为空时，将 `incoming` 中的元素依次转移到 `outgoing`。
 * 每个元素最多经历一次入栈、一次转移和一次出栈，因此 `dequeue()` 的摊还时间复杂度为 O(1)，
 * 避免了数组 `shift()` 每次都要整体移动后续元素的 O(n) 开销。
 */
class FifoQueue<T> {
	private readonly incoming: T[] = [];
	private readonly outgoing: T[] = [];

	get length(): number {
		return this.incoming.length + this.outgoing.length;
	}

	enqueue(value: T): void {
		this.incoming.push(value);
	}

	dequeue(): T | undefined {
		if (this.outgoing.length === 0) {
			while (this.incoming.length > 0) {
				this.outgoing.push(this.incoming.pop() as T);
			}
		}
		return this.outgoing.pop();
	}
}

/**
 * 通用异步事件流（生产者-消费者桥接队列）：
 * - 泛型参数 `T` 是流中每条事件的类型，`R` 是流结束时 `result()` 返回的汇总结果类型（默认等于 `T`）。
 * - 生产者随时调用 `push(event)` 写入事件，消费者用 `for await (const e of stream)` 逐条读取。
 * - 数据先到时先入 `queue` 缓冲；消费者先到时把待决 Promise 的 `resolve` 存入 `waiting` 并暂停，
 *   待后续 `push()` 或 `end()` 调用该 `resolve` 后恢复执行。
 */
export class EventStream<T, R = T> implements AsyncIterable<T> {
	/** 缓冲队列：生产者比消费者快时，暂存已到达但尚未被 `for await` 取走的事件。 */
	private readonly queue = new FifoQueue<T>();
	/**
	 * 等待队列：消费者比生产者快时，暂存挂起在 `await` 上的 Promise 的 `resolve` 回调。
	 * 类型 `(value: IteratorResult<T>) => void` 表示：调用它并传入 `{ value, done }`，即可让对应的 `await` 立即恢复并拿到该对象。
	 */
	private readonly waiting = new FifoQueue<(value: IteratorResult<T>) => void>();
	private done = false;
	/** 给 `result()` 返回的 Promise；创建时处于 pending 状态，直到终结事件到来才被 resolve。 */
	private readonly finalResultPromise: Promise<R>;
	/** 保存 `finalResultPromise` 的 `resolve` 回调：调用它即可让 `await stream.result()` 恢复并返回最终结果。 */
	private resolveFinalResult!: (result: R) => void;
	private readonly isComplete: (event: T) => boolean;
	private readonly extractResult: (event: T) => R;

	constructor(isComplete: (event: T) => boolean, extractResult: (event: T) => R) {
		this.isComplete = isComplete;
		this.extractResult = extractResult;
		// new Promise 的执行器会立刻同步运行，把 resolve 回调保存到实例属性上（等价于现代 JS 的 Promise.withResolvers()）。
		this.finalResultPromise = new Promise((resolve) => {
			this.resolveFinalResult = resolve;
		});
	}

	/** 推入一条新事件；若命中终结事件则标记流完成并 resolve `result()`。 */
	push(event: T): void {
		if (this.done) return;

		if (this.isComplete(event)) {
			this.done = true;
			// 完成 finalResultPromise，让所有等待 `await stream.result()` 的调用方拿到最终结果。
			this.resolveFinalResult(this.extractResult(event));
		}

		// 先检查是否有消费者正在 waiting 中挂起等待：
		// - 有：取出队首的 resolve 回调并传入 { value: event, done: false }，直接唤醒该消费者；
		// - 没有：将事件存入 queue 缓冲，待消费者下次迭代读取。
		const waiter = this.waiting.dequeue();
		if (waiter) {
			waiter({ value: event, done: false });
		} else {
			this.queue.enqueue(event);
		}
	}

	/** 显式结束事件流，并通知所有仍在 waiting 中挂起的消费者结束迭代。 */
	end(result?: R): void {
		this.done = true;
		if (result !== undefined) {
			this.resolveFinalResult(result);
		}
		// 逐个调用剩余的 resolve 回调并传入 done: true，使挂起中的 `for await...of` 正常退出。
		while (this.waiting.length > 0) {
			const waiter = this.waiting.dequeue();
			waiter?.({ value: undefined as unknown as T, done: true });
		}
	}

	/** 实现 JS 异步可迭代协议，让实例可以直接配合 `for await...of` 使用。 */
	async *[Symbol.asyncIterator](): AsyncIterator<T> {
		while (true) {
			// 1. 缓冲队列中有现成事件：按先进先出顺序直接取出并 yield，无需等待。
			if (this.queue.length > 0) {
				yield this.queue.dequeue() as T;
			} else if (this.done) {
				// 2. 缓冲队列已空且流已结束：return 结束异步生成器，退出 for await...of。
				return;
			} else {
				// 3. 缓冲队列暂时为空但流尚未结束：
				//    创建一个待决 Promise，将其 resolve 回调存入 this.waiting，并在这一行 await 挂起；
				//    当后续 push() 或 end() 调用该 resolve({ value, done }) 时，await 恢复并将结果赋给 next。
				const next = await new Promise<IteratorResult<T>>((resolve) => {
					this.waiting.enqueue(resolve);
				});
				if (next.done) return;
				yield next.value;
			}
		}
	}

	/** 返回终结事件对应的汇总结果 Promise。 */
	result(): Promise<R> {
		return this.finalResultPromise;
	}
}

/**
 * 专门用于一次助手流式回复的事件流，终结事件约定为 `done` 或 `error`。
 * `implements AssistantMessageStream` 确保该类满足对外暴露的只读流接口。
 * 与官方 pi-ai 的差异：官方还在终结时用单调时钟 `performance.now()` 自动计算并写入 `durationMs` 耗时字段。
 */
export class AssistantMessageEventStream
	extends EventStream<AssistantMessageEvent, AssistantMessage>
	implements AssistantMessageStream
{
	constructor() {
		super(
			(event) => event.type === "done" || event.type === "error",
			(event) => {
				if (event.type === "done") return event.message;
				if (event.type === "error") return event.error;
				throw new Error("终结事件必须是 done 或 error。");
			},
		);
	}
}

/**
 * 创建一条新的助手流式回复事件流的工厂函数。
 * 沿用官方 pi-ai 的导出习惯：统一使用工厂函数风格（与 `createModels`、`createProvider` 一致），
 * 方便隔离内部类实现变化，也便于作为普通函数回调传递。
 */
export function createAssistantMessageEventStream(): AssistantMessageEventStream {
	return new AssistantMessageEventStream();
}

/**
 * 构造一条带错误或取消原因的助手消息，供流式 `error` 事件与 `result()` 共用。
 * 让调用方无需 try/catch 整个流，也能从 `reply.stopReason`（`"error"` 或 `"aborted"`）与 `reply.errorMessage` 统一获知终止原因。
 */
export function createErrorAssistantMessage(
	model: Model,
	error: unknown,
	stopReason: "error" | "aborted" = "error",
): AssistantMessage {
	const errorMessage = error instanceof Error ? error.message : String(error);
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		stopReason,
		errorMessage,
		timestamp: Date.now(),
	};
}
