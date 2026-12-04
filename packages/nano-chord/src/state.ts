/**
 * 可读取当前值的响应式状态接口。
 *
 * 11.1 先实现最基础的同步读取属性 `value`（用于 `constant()`）；
 * 11.3 实现事务文档与监听时再在此基础上扩展 `watch()` 订阅能力。
 */
export type Watchable<T> = {
	readonly value: T;
};

/**
 * 将一个固定不变的值包装为只读 `Watchable<T>`。
 */
export function constant<T>(value: T): Watchable<T> {
	return {
		get value(): T {
			return value;
		},
	};
}
