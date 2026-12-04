/**
 * Chord 运行时错误码集合。
 *
 * 与官方 `@earendil-works/chord` 相比，教学版保留最常用的五类错误码，
 * 省略了热重载冲突、网络流控等分布式运维错误码。
 */
export type ChordErrorCode =
	| "invalid"
	| "released"
	| "closed"
	| "not_found"
	| "denied"
	| "canceled"
	| "busy"
	| "internal";

/**
 * Chord 运行时边界错误。
 *
 * 当调用方传入不符合合约 Schema 的参数（`"invalid"`）、访问已释放的活引用（`"released"`）、
 * 操作已关闭的宿主（`"closed"`）或请求未注册合约（`"not_found"`）时统一抛出此类错误。
 */
export class ChordError extends Error {
	readonly code: ChordErrorCode;
	readonly reason?: string;

	constructor(code: ChordErrorCode, message: string, reason?: string) {
		super(message);
		this.name = "ChordError";
		this.code = code;
		this.reason = reason;
	}
}

/**
 * 判断未知异常是否为 `ChordError`，可选按错误码 `code` 进一步收窄类型。
 *
 * 复杂类型说明：`error is ChordError & { readonly code: C }` 利用 TypeScript 类型谓词，
 * 当传入 `"invalid"` 等具体字面量时，调用方在 `if` 分支内拿到的 `error.code` 会直接收窄为该字面量类型。
 */
export function isChordError<C extends ChordErrorCode = ChordErrorCode>(
	error: unknown,
	code?: C,
): error is ChordError & { readonly code: C } {
	if (!(error instanceof ChordError)) return false;
	return code === undefined ? true : error.code === code;
}
