// 重新导出 nano-pi-schema 的常用构建器与类型，与官方 @earendil-works/chord 主入口保持一致。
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
	type MethodDef,
	type MethodFn,
	method,
	type ParamsOf,
	type Reference,
} from "./contracts.ts";
export {
	type CheckpointPredicate,
	type DocumentDef,
	defineDocument,
	type KeyedDocumentDef,
	type KeyedDocumentHandle,
	type SingletonDocumentDef,
	type SingletonDocumentHandle,
	type TxContext,
} from "./documents.ts";
export { ChordError, type ChordErrorCode, isChordError } from "./errors.ts";
export {
	createHost,
	defineFacet,
	type Facet,
	type FacetEntry,
	type FacetRegistrar,
	type Host,
	type HostOptions,
	type SelfContext,
} from "./host.ts";
export {
	constant,
	mapShared,
	type Watchable,
	type WatchFrame,
	type WatchHandle,
	type WatchListener,
} from "./state.ts";
