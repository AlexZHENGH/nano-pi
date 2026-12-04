/**
 * 显式调用上下文。
 *
 * 与官方 `@earendil-works/chord/context` 相比，本节先实现取消信号 `abortSignal`；
 * 遥测 Span（`telemetry`）留到第 13 章 `nano-pi-telemetry` 再接入。
 */
export type Context = {
	/** 当上下文被取消时触发中断的信号；永不取消的根上下文中为 `undefined`。 */
	readonly abortSignal?: AbortSignal;
};

/** 永不取消的根上下文，用于无超时或无取消需求的普通调用。 */
export const BACKGROUND_CONTEXT: Context = Object.freeze({});

/**
 * 从父上下文派生一个可手动取消的子上下文。
 *
 * 若父上下文自身已被取消（或稍后取消），子上下文也会联动取消。
 */
export function withCancel(parent: Context = BACKGROUND_CONTEXT): {
	context: Context;
	cancel: (reason?: unknown) => void;
} {
	const controller = new AbortController();

	// 若父上下文已经取消，立即同步中断子控制器；否则监听父信号实现级联取消。
	const parentSignal = parent.abortSignal;
	if (parentSignal) {
		if (parentSignal.aborted) {
			controller.abort(parentSignal.reason);
		} else {
			parentSignal.addEventListener(
				"abort",
				() => {
					controller.abort(parentSignal.reason);
				},
				{ once: true },
			);
		}
	}

	return {
		context: { abortSignal: controller.signal },
		cancel: (reason?: unknown) => {
			if (!controller.signal.aborted) {
				controller.abort(reason);
			}
		},
	};
}
