import { diffValues, type Op } from "nano-chord/delta";
import { defineDoc } from "../documents.ts";
import type { Session } from "../session/session.ts";
import type { ConversationId } from "../types.ts";
import { DeferredCoalescer } from "./live-coalescer.ts";

/** 对话实时流式文档 `pi.live` 的状态结构。 */
export type LiveState = {
	active: boolean;
	thinking: string;
	text: string;
};

/**
 * 对话作用域的实时流式文档（`pi.live`）。
 *
 * 采用 `history: "latest"` 与 `fork: "empty"`：
 * - 在长生成期间按 `persistWithinMs` 窗口定期合并落盘，防止进程崩溃时丢失全部进度；
 * - 复用 `nano-chord/delta` 将字符串增长压缩为 `["a", ["thinking" | "text"], suffix]` 补丁。
 */
export const LiveDoc = defineDoc<LiveState>("pi.live", {
	scope: "conversation",
	history: "latest",
	fork: "empty",
	initial: () => ({ active: false, thinking: "", text: "" }),
});

/** 推送给 `harness.watchLive()` 订阅者的实时帧。 */
export type LiveFrame = {
	readonly conversationId: ConversationId;
	readonly state: LiveState;
	readonly ops: readonly Op[];
};

/** 实时流式推送与延迟落盘的窗口配置。 */
export type LiveStreamOptions = {
	/** 向内存实时订阅者推送增量帧的节流间隔（毫秒），默认 100ms。 */
	readonly partialIntervalMs?: number;
	/** 合并刷盘到 `LiveDoc` 的最大窗口（毫秒），默认 1000ms。 */
	readonly persistWithinMs?: number;
};

/** `watchLive()` 监听器类型。 */
export type LiveListener = (frame: LiveFrame) => void;

/**
 * 管理所有对话实时流式状态与 `DeferredCoalescer` 生命周期的中心枢纽。
 */
export class LiveStreamHub {
	private readonly session: Session;
	private readonly partialIntervalMs: number;
	private readonly persistWithinMs: number;
	private readonly listeners = new Map<ConversationId, Set<LiveListener>>();
	private readonly coalescers = new Map<ConversationId, DeferredCoalescer<LiveState>>();
	private readonly lastEmitted = new Map<ConversationId, LiveState>();

	constructor(session: Session, options: LiveStreamOptions = {}) {
		this.session = session;
		this.partialIntervalMs = options.partialIntervalMs ?? 100;
		this.persistWithinMs = options.persistWithinMs ?? 1000;
	}

	/** 订阅指定对话的高频内存实时帧，返回取消订阅函数。 */
	watch(conversationId: ConversationId, listener: LiveListener): () => void {
		const set = this.listeners.get(conversationId) ?? new Set();
		set.add(listener);
		this.listeners.set(conversationId, set);
		return () => {
			set.delete(listener);
			if (set.size === 0) {
				this.listeners.delete(conversationId);
			}
		};
	}

	/** 喂入一次模型流式生成的新状态，由双窗口合并器分别节流推内存与定期落盘。 */
	push(conversationId: ConversationId, state: LiveState): void {
		const coalescer = this.getOrCreateCoalescer(conversationId);
		coalescer.push(structuredClone(state));
	}

	/** 生成结束或出错时先冲刷最后一帧完整文本，再清空 `pi.live` 活跃态。 */
	async finish(conversationId: ConversationId): Promise<void> {
		const coalescer = this.coalescers.get(conversationId);
		if (!coalescer) return;
		await coalescer.flush();
		await coalescer.flush({ active: false, thinking: "", text: "" });
		this.coalescers.delete(conversationId);
		this.lastEmitted.delete(conversationId);
	}

	private getOrCreateCoalescer(conversationId: ConversationId): DeferredCoalescer<LiveState> {
		let coalescer = this.coalescers.get(conversationId);
		if (coalescer) return coalescer;

		coalescer = new DeferredCoalescer<LiveState>({
			partialIntervalMs: this.partialIntervalMs,
			persistWithinMs: this.persistWithinMs,
			onEmitLive: (nextState) => {
				const prev = this.lastEmitted.get(conversationId) ?? LiveDoc.initial();
				const ops = diffValues(prev, nextState);
				this.lastEmitted.set(conversationId, structuredClone(nextState));
				const set = this.listeners.get(conversationId);
				if (!set || ops.length === 0) return;
				const frame: LiveFrame = {
					conversationId,
					state: structuredClone(nextState),
					ops,
				};
				for (const listener of set) {
					listener(frame);
				}
			},
			onPersist: async (nextState) => {
				await this.session.commit((tx) => {
					tx.setDoc(LiveDoc, nextState, conversationId);
				});
			},
		});
		this.coalescers.set(conversationId, coalescer);
		return coalescer;
	}
}
