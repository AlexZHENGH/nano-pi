// 重新导出 nano-pi-schema 的常用构建器与类型。
export {
	arr,
	bool,
	int,
	lit,
	num,
	obj,
	opt,
	type Properties,
	type Schema,
	type Static,
	type StaticObject,
	str,
} from "nano-pi-schema";
export {
	type ImplOf,
	isMethodDef,
	type LocalContract,
	local,
	type MemberDef,
	type Method,
	type MethodFn,
	method,
	type ParamsOf,
	type Reference,
} from "./contracts.ts";
export { ChordError, type ChordErrorCode, isChordError } from "./errors.ts";
export {
	createHost,
	defineFacet,
	type Facet,
	type FacetEntry,
	type FacetHost,
	type Host,
	type HostOptions,
	type Self,
} from "./host.ts";
export { constant, type Watchable } from "./state.ts";
