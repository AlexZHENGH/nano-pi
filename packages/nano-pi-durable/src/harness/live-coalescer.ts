/** 延迟落盘合并器的配置选项。 */
export type DeferredCoalescerOptions<T> = {
	/** 推送内存实时帧的节流间隔（毫秒），生产默认 100ms。 */
	readonly partialIntervalMs: number;
	/** 合并刷盘到持久化存储的最大等待窗口（毫秒），生产默认 1000ms。 */
	readonly persistWithinMs: number;
	/** 向实时订阅者推送最新快照的回调。 */
	readonly onEmitLive: (value: T) => void;
	/** 将最新快照原子写入持久化存储的回调。 */
	readonly onPersist: (value: T) => Promise<void>;
};

/**
 * 双窗口延迟落盘合并器。
 *
 * 解决流式模型生成中的“高频 UI 展示”与“低频安全落盘”矛盾：
 * - 收到高频 `push(value)` 时，按 `partialIntervalMs` 节流推送内存实时帧（不阻塞流式读取）；
 * - 同时启动 `persistWithinMs` 窗口，到期后把窗口内所有变更合并为一次存储写入；
 * - 生成结束或出错时调用 `flush()`，清理全部定时器，把尚未推送和尚未落盘的最新值强制刷出。
 */
export class DeferredCoalescer<T> {
	private readonly options: DeferredCoalescerOptions<T>;
	private latest: T | undefined;
	private dirtyLive = false;
	private dirtyPersist = false;
	private liveTimer: ReturnType<typeof setTimeout> | undefined;
	private persistTimer: ReturnType<typeof setTimeout> | undefined;
	private persistChain: Promise<void> = Promise.resolve();

	constructor(options: DeferredCoalescerOptions<T>) {
		this.options = options;
	}

	/**
	 * 喂入一条最新的流式状态快照。
	 *
	 * 规则：
	 * 1. 记录 `latest = value`，标记 `dirtyLive = true` 与 `dirtyPersist = true`；
	 * 2. 若 `liveTimer` 尚未启动，启动一个 `partialIntervalMs` 的定时器，到期时清空 `liveTimer`、
	 *    若 `dirtyLive` 为真则清除标记并调用 `onEmitLive(latest)`；
	 * 3. 若 `persistTimer` 尚未启动且 `Number.isFinite(persistWithinMs)`，启动一个 `persistWithinMs` 的定时器，
	 *    到期时清空 `persistTimer`、若 `dirtyPersist` 为真则清除标记并把 `onPersist(latest)` 串行追加到 `persistChain`。
	 */
	push(value: T): void {
		// 更新 latest 与脏标记，并按需调度 liveTimer（内存节流）与 persistTimer（合并落盘）。
		this.latest = value;
		this.dirtyLive = true;
		this.dirtyPersist = true;

		if (!this.liveTimer) {
			this.liveTimer = setTimeout(() => {
				this.liveTimer = undefined;
				if (this.dirtyLive && this.latest !== undefined) {
					this.dirtyLive = false;
					this.options.onEmitLive(this.latest);
				}
			}, this.options.partialIntervalMs);
		}

		if (!this.persistTimer && Number.isFinite(this.options.persistWithinMs)) {
			this.persistTimer = setTimeout(() => {
				this.persistTimer = undefined;
				if (this.dirtyPersist && this.latest !== undefined) {
					this.dirtyPersist = false;
					const snapshot = this.latest;
					this.persistChain = this.persistChain.then(() => this.options.onPersist(snapshot));
				}
			}, this.options.persistWithinMs);
		}
	}

	/**
	 * 强制冲刷全部待推送帧与待落盘状态（常用于流结束或出错前）。
	 *
	 * 规则：
	 * 1. 若传入 `finalValue`，先更新 `latest = finalValue` 并标记 `dirtyLive = true`、`dirtyPersist = true`；
	 * 2. 立即清除 `liveTimer` 与 `persistTimer`；
	 * 3. 若 `dirtyLive` 且 `latest !== undefined`，立即清除标记并调用 `onEmitLive(latest)`；
	 * 4. 若 `dirtyPersist` 且 `latest !== undefined`，清除标记并将 `onPersist(latest)` 串行追加到 `persistChain`；
	 * 5. 等待 `persistChain` 全部落盘完成后返回。
	 */
	async flush(finalValue?: T): Promise<void> {
		// 清理定时器，强制推送最后一帧并等待所有挂起落盘完成。
		if (finalValue !== undefined) {
			this.latest = finalValue;
			this.dirtyLive = true;
			this.dirtyPersist = true;
		}

		if (this.liveTimer) {
			clearTimeout(this.liveTimer);
			this.liveTimer = undefined;
		}
		if (this.persistTimer) {
			clearTimeout(this.persistTimer);
			this.persistTimer = undefined;
		}

		if (this.dirtyLive && this.latest !== undefined) {
			this.dirtyLive = false;
			this.options.onEmitLive(this.latest);
		}
		if (this.dirtyPersist && this.latest !== undefined) {
			this.dirtyPersist = false;
			const snapshot = this.latest;
			this.persistChain = this.persistChain.then(() => this.options.onPersist(snapshot));
		}

		await this.persistChain;
	}
}
