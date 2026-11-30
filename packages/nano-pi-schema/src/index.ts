export {
	type Annotations,
	arr,
	bool,
	int,
	isOptionalSchema,
	lit,
	type NumberOptions,
	num,
	type ObjectOptions,
	type OptionalSchema,
	obj,
	opt,
	type Properties,
	type Schema,
	type Static,
	type StaticObject,
	type StringOptions,
	str,
} from "./builders.ts";
export type {
	JsonSchema,
	ParseResult,
	ValidationError,
	Validator,
} from "./types.ts";
export { compile } from "./validator.ts";
