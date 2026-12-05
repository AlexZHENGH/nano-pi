import type {
	SpanAttributes,
	TelemetryContext,
	TelemetryCounter,
	TelemetryHistogram,
	TelemetryMetrics,
	TelemetrySpan,
	TelemetryUpDownCounter,
} from "./types.ts";

/** 遥测属性支持的基础类型字面量。 */
export type TelemetryAttributeType =
	| "string"
	| "number"
	| "boolean"
	| "string[]"
	| "number[]"
	| "boolean[]";

/** 遥测属性通用元信息：描述、敏感度与基数提示。 */
export type TelemetryAttributeMetadata = {
	readonly description: string;
	readonly sensitive?: boolean;
	readonly cardinality?: "low" | "high";
};

/** 单个遥测属性定义：支持通过 `values` / `elementValues` 收窄到字面量枚举联合类型。 */
export type TelemetryAttributeDefinition = TelemetryAttributeMetadata &
	(
		| {
				readonly type: "string";
				readonly values?: readonly string[];
				readonly examples?: readonly string[];
		  }
		| {
				readonly type: "number";
				readonly values?: readonly number[];
				readonly examples?: readonly number[];
		  }
		| {
				readonly type: "boolean";
				readonly values?: readonly boolean[];
				readonly examples?: readonly boolean[];
		  }
		| {
				readonly type: "string[]";
				readonly elementValues?: readonly string[];
				readonly examples?: readonly (readonly string[])[];
		  }
		| {
				readonly type: "number[]";
				readonly elementValues?: readonly number[];
				readonly examples?: readonly (readonly number[])[];
		  }
		| {
				readonly type: "boolean[]";
				readonly elementValues?: readonly boolean[];
				readonly examples?: readonly (readonly boolean[])[];
		  }
	);

/** Span 启动属性定义：显式声明 `required` 以区分必填与可选。 */
export type TelemetryStartAttributeDefinition = TelemetryAttributeDefinition & {
	readonly required: boolean;
};

/** 事件属性定义。 */
export type TelemetryEventAttributeDefinition = TelemetryAttributeDefinition & {
	readonly required: boolean;
};

/** Span 事件定义。 */
export type TelemetryEventDefinition = {
	readonly description: string;
	readonly attributes: Record<string, TelemetryEventAttributeDefinition>;
};

/** Span 父级关系文档声明。 */
export type TelemetryParentDefinition =
	| { readonly kind: "any" }
	| { readonly kind: "root_or_external" }
	| { readonly kind: "spans"; readonly spans: readonly string[] };

/** 单个 Span 的 Schema 定义。 */
export type TelemetrySpanDefinition = {
	readonly description: string;
	readonly parents: TelemetryParentDefinition;
	readonly startAttributes: Record<string, TelemetryStartAttributeDefinition>;
	readonly endAttributes: Record<string, TelemetryAttributeDefinition>;
	readonly events?: Record<string, TelemetryEventDefinition>;
	readonly status: {
		readonly default: "ok";
		readonly errorWhen: string;
	};
};

/** 指标维度属性定义：限定低基数（`cardinality?: "low"`）以防存储爆炸。 */
export type TelemetryMetricAttributeDefinition = TelemetryStartAttributeDefinition & {
	readonly cardinality?: "low";
};

/** 单个指标的 Schema 定义（`counter`、`upDownCounter` 或带可选 `boundaries` 的 `histogram`）。 */
export type TelemetryMetricDefinition = {
	readonly description: string;
	readonly unit?: string;
	readonly attributes: Record<string, TelemetryMetricAttributeDefinition>;
} & (
	| {
			readonly kind: "counter" | "upDownCounter";
			readonly boundaries?: never;
	  }
	| {
			readonly kind: "histogram";
			readonly boundaries?: readonly number[];
	  }
);

/** 完整的遥测词表 Schema 定义。 */
export type TelemetrySchemaDefinition = {
	readonly version: number;
	readonly spans: Record<string, TelemetrySpanDefinition>;
	readonly metrics?: Record<string, TelemetryMetricDefinition>;
};

/**
 * 声明一份可序列化的类型化遥测 Schema。
 *
 * `const T` 泛型参数会保留所有字符串字面量与 `values` 元组，零运行时开销。
 */
export function defineTelemetrySchema<const T extends TelemetrySchemaDefinition>(schema: T): T {
	return schema;
}

/**
 * 条件类型：从单个 `TelemetryAttributeDefinition` 推导出对应的 TypeScript 值类型。
 *
 * 展开示例：
 * - `{ type: "string", values: ["interactive", "headless"] }` → `"interactive" | "headless"`
 * - `{ type: "number" }` → `number`
 */
type AttributeDefinitionValue<Definition extends TelemetryAttributeDefinition> =
	Definition extends {
		readonly type: "string";
		readonly values: readonly (infer Value extends string)[];
	}
		? Value
		: Definition extends { readonly type: "string" }
			? string
			: Definition extends {
						readonly type: "number";
						readonly values: readonly (infer Value extends number)[];
					}
				? Value
				: Definition extends { readonly type: "number" }
					? number
					: Definition extends {
								readonly type: "boolean";
								readonly values: readonly (infer Value extends boolean)[];
							}
						? Value
						: Definition extends { readonly type: "boolean" }
							? boolean
							: Definition extends {
										readonly type: "string[]";
										readonly elementValues: readonly (infer Value extends string)[];
									}
								? readonly Value[]
								: Definition extends { readonly type: "string[]" }
									? readonly string[]
									: Definition extends {
												readonly type: "number[]";
												readonly elementValues: readonly (infer Value extends number)[];
											}
										? readonly Value[]
										: Definition extends { readonly type: "number[]" }
											? readonly number[]
											: Definition extends {
														readonly type: "boolean[]";
														readonly elementValues: readonly (infer Value extends boolean)[];
													}
												? readonly Value[]
												: readonly boolean[];

/** 筛选出 `required: true` 的必填属性键名。 */
type RequiredAttributeNames<
	Definitions extends Record<
		string,
		TelemetryStartAttributeDefinition | TelemetryEventAttributeDefinition
	>,
> = {
	[Name in keyof Definitions]-?: Definitions[Name]["required"] extends true ? Name : never;
}[keyof Definitions];

/** 筛选出 `required: false` 的可选属性键名。 */
type OptionalAttributeNames<
	Definitions extends Record<
		string,
		TelemetryStartAttributeDefinition | TelemetryEventAttributeDefinition
	>,
> = Exclude<keyof Definitions, RequiredAttributeNames<Definitions>>;

/** 将属性定义字典展开为带必填键与可选键的对象类型（空字典时退化为 `Record<string, never>`）。 */
export type InferRequiredAndOptionalAttributes<
	Definitions extends Record<
		string,
		TelemetryStartAttributeDefinition | TelemetryEventAttributeDefinition
	>,
> = keyof Definitions extends never
	? Record<string, never>
	: {
			[Name in RequiredAttributeNames<Definitions>]: AttributeDefinitionValue<Definitions[Name]>;
		} & {
			[Name in OptionalAttributeNames<Definitions>]?: AttributeDefinitionValue<Definitions[Name]>;
		};

/** 将结束属性字典展开为全可选对象类型。 */
export type InferOptionalAttributes<
	Definitions extends Record<string, TelemetryAttributeDefinition>,
> = keyof Definitions extends never
	? Record<string, never>
	: {
			[Name in keyof Definitions]?: AttributeDefinitionValue<Definitions[Name]>;
		};

/**
 * 精确属性约束：把调用方多传的未知键映射为 `never`，在编译期直接拒绝拼写错误或未声明属性。
 *
 * 展开示例：期望 `{ session: string }` 时传入 `{ session: "S1", typo: 1 }`，
 * `Exclude<keyof Actual, keyof Expected>` 为 `"typo"`，导致 `typo: never` 报错。
 */
export type ExactTelemetryAttributes<Expected, Actual extends Expected> = Actual &
	Record<Exclude<keyof Actual, keyof Expected>, never>;

export type TelemetrySchemaSpanName<Schema extends TelemetrySchemaDefinition> =
	keyof Schema["spans"] & string;

type SchemaSpan<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = Schema["spans"][Name];

export type TelemetrySchemaSpanStartAttributes<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = SchemaSpan<Schema, Name>["startAttributes"] extends infer Definitions extends Record<
	string,
	TelemetryStartAttributeDefinition
>
	? InferRequiredAndOptionalAttributes<Definitions>
	: never;

export type TelemetrySchemaSpanEndAttributes<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = SchemaSpan<Schema, Name>["endAttributes"] extends infer Definitions extends Record<
	string,
	TelemetryAttributeDefinition
>
	? InferOptionalAttributes<Definitions>
	: never;

type SchemaSpanEvents<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = SchemaSpan<Schema, Name> extends {
	readonly events: infer Events extends Record<string, TelemetryEventDefinition>;
}
	? Events
	: Record<never, never>;

export type TelemetrySchemaSpanEventName<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = keyof SchemaSpanEvents<Schema, Name> & string;

type SchemaSpanEventAttributeDefinitions<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
	EventName extends TelemetrySchemaSpanEventName<Schema, Name>,
> = SchemaSpanEvents<Schema, Name> extends infer Events
	? EventName extends keyof Events
		? Events[EventName] extends {
				readonly attributes: infer Definitions extends Record<
					string,
					TelemetryEventAttributeDefinition
				>;
			}
			? Definitions
			: Record<never, never>
		: Record<never, never>
	: Record<never, never>;

type EventArguments<
	Definitions extends Record<string, TelemetryEventAttributeDefinition>,
	Attributes extends InferRequiredAndOptionalAttributes<Definitions>,
> = [RequiredAttributeNames<Definitions>] extends [never]
	? [
			attributes?: ExactTelemetryAttributes<
				InferRequiredAndOptionalAttributes<Definitions>,
				Attributes
			>,
		]
	: [
			attributes: ExactTelemetryAttributes<
				InferRequiredAndOptionalAttributes<Definitions>,
				Attributes
			>,
		];

/** 绑定到特定 Schema Span 的强类型 `TelemetrySpan`：约束 `addEvent` 与 `setAttributes`。 */
export type SchemaTelemetrySpan<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = Omit<TelemetrySpan, "addEvent" | "setAttributes"> & {
	addEvent<
		EventName extends TelemetrySchemaSpanEventName<Schema, Name>,
		const Attributes extends InferRequiredAndOptionalAttributes<
			SchemaSpanEventAttributeDefinitions<Schema, Name, EventName>
		> = InferRequiredAndOptionalAttributes<
			SchemaSpanEventAttributeDefinitions<Schema, Name, EventName>
		>,
	>(
		name: EventName,
		...args: EventArguments<
			SchemaSpanEventAttributeDefinitions<Schema, Name, EventName>,
			Attributes
		>
	): void;
	setAttributes<const Attributes extends TelemetrySchemaSpanEndAttributes<Schema, Name>>(
		attributes: ExactTelemetryAttributes<
			TelemetrySchemaSpanEndAttributes<Schema, Name>,
			Attributes
		>,
	): void;
};

type TelemetrySchemaTuple = readonly [TelemetrySchemaDefinition, ...TelemetrySchemaDefinition[]];

type SpanNameInSchema<Schema extends TelemetrySchemaDefinition> =
	Schema extends TelemetrySchemaDefinition ? TelemetrySchemaSpanName<Schema> : never;

type SpanNameInSchemas<Schemas extends TelemetrySchemaTuple> = SpanNameInSchema<Schemas[number]>;

type SpanStartAttributesInSchema<
	Schema extends TelemetrySchemaDefinition,
	Name extends string,
> = Schema extends TelemetrySchemaDefinition
	? Name extends TelemetrySchemaSpanName<Schema>
		? TelemetrySchemaSpanStartAttributes<Schema, Name>
		: never
	: never;

type SpanInSchema<
	Schema extends TelemetrySchemaDefinition,
	Name extends string,
> = Schema extends TelemetrySchemaDefinition
	? Name extends TelemetrySchemaSpanName<Schema>
		? SchemaTelemetrySpan<Schema, Name>
		: never
	: never;

/**
 * 递归检查多份 Schema 元组中是否存在同名 Span，若存在冲突则返回冲突的 Span 名联合。
 */
type DuplicateTelemetrySpanNames<
	Schemas extends readonly TelemetrySchemaDefinition[],
	Seen extends string = never,
> = Schemas extends readonly [
	infer Schema extends TelemetrySchemaDefinition,
	...infer Rest extends readonly TelemetrySchemaDefinition[],
]
	?
			| Extract<TelemetrySchemaSpanName<Schema>, Seen>
			| DuplicateTelemetrySpanNames<Rest, Seen | TelemetrySchemaSpanName<Schema>>
	: never;

type UniqueTelemetrySchemas<Schemas extends TelemetrySchemaTuple> = [
	DuplicateTelemetrySpanNames<Schemas>,
] extends [never]
	? unknown
	: { readonly "duplicate telemetry span names": DuplicateTelemetrySpanNames<Schemas> };

/** 将联合类型转为交叉类型，用于在 `TypedSpanStarter` 中合成每个 Span 名称对应的函数重载。 */
type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (
	value: infer Intersection,
) => void
	? Intersection
	: never;

type TypedSpanStarterForName<
	Schemas extends TelemetrySchemaTuple,
	Name extends SpanNameInSchemas<Schemas>,
> = <const Attributes extends SpanStartAttributesInSchema<Schemas[number], Name>, Result>(
	name: Name,
	attributes: ExactTelemetryAttributes<
		SpanStartAttributesInSchema<Schemas[number], Name>,
		Attributes
	>,
	callback: (
		span: SpanInSchema<Schemas[number], Name>,
		startChildSpan: TypedSpanStarter<Schemas>,
	) => Result | Promise<Result>,
) => Promise<Result>;

/** 绑定到一组 Schema 的强类型 Span 启动器重载集合。 */
export type TypedSpanStarter<Schemas extends TelemetrySchemaTuple> = UnionToIntersection<
	{
		[Name in SpanNameInSchemas<Schemas>]: TypedSpanStarterForName<Schemas, Name>;
	}[SpanNameInSchemas<Schemas>]
>;

/**
 * 将显式 `TelemetryContext` 绑定到一份或多份 Schema 的 Span 词表。
 *
 * 行为要求：
 * 1. 返回一个函数 `(name, attributes, callback)`，内部调用 `telemetryContext.startSpan({ name, attributes }, ...)`;
 * 2. 在 `startSpan` 回调内递归调用 `createTypedSpanStarter(span, schemas)` 得到 `startChildSpan`，
 *    并把 `(span, startChildSpan)` 传给用户的 `callback`；
 * 3. 零运行时 Schema 校验，所有名称与属性约束均在 TypeScript 编译期完成。
 */
export function createTypedSpanStarter<const Schemas extends TelemetrySchemaTuple>(
	telemetryContext: TelemetryContext,
	schemas: Schemas & UniqueTelemetrySchemas<Schemas>,
): TypedSpanStarter<Schemas> {
	const starter = (
		name: string,
		attributes: SpanAttributes,
		callback: (span: TelemetrySpan, startChildSpan: TypedSpanStarter<Schemas>) => unknown,
	): Promise<unknown> =>
		telemetryContext.startSpan({ name, attributes }, (span) =>
			callback(span, createTypedSpanStarter(span, schemas)),
		);
	return starter as TypedSpanStarter<Schemas>;
}

// ============================================================================
// 类型化指标（createTypedMetrics）
// ============================================================================

type MetricKind = TelemetryMetricDefinition["kind"];

type MetricsOf<Schema extends TelemetrySchemaDefinition> = Schema extends {
	readonly metrics: infer Metrics extends Record<string, TelemetryMetricDefinition>;
}
	? Metrics
	: Record<never, never>;

type MetricNames<
	Schema extends TelemetrySchemaDefinition,
	Kind extends MetricKind,
> = Schema extends TelemetrySchemaDefinition
	? {
			[Name in keyof MetricsOf<Schema>]: MetricsOf<Schema>[Name] extends { readonly kind: Kind }
				? Name
				: never;
		}[keyof MetricsOf<Schema>] &
			string
	: never;

type MetricByName<
	Schema extends TelemetrySchemaDefinition,
	Name extends string,
> = Schema extends TelemetrySchemaDefinition
	? Name extends keyof MetricsOf<Schema>
		? MetricsOf<Schema>[Name]
		: never
	: never;

type DuplicateMetricNames<
	Schemas extends readonly TelemetrySchemaDefinition[],
	Seen extends string = never,
> = Schemas extends readonly [
	infer Schema extends TelemetrySchemaDefinition,
	...infer Rest extends readonly TelemetrySchemaDefinition[],
]
	?
			| Extract<keyof MetricsOf<Schema> & string, Seen>
			| DuplicateMetricNames<Rest, Seen | (keyof MetricsOf<Schema> & string)>
	: never;

type MetricAttributes<Definition extends TelemetryMetricDefinition> =
	InferRequiredAndOptionalAttributes<Definition["attributes"]>;

type MeasurementArguments<
	Definition extends TelemetryMetricDefinition,
	Attributes extends MetricAttributes<Definition>,
> = [RequiredAttributeNames<Definition["attributes"]>] extends [never]
	? [attributes?: ExactTelemetryAttributes<MetricAttributes<Definition>, Attributes>]
	: [attributes: ExactTelemetryAttributes<MetricAttributes<Definition>, Attributes>];

/** 绑定到 Schema 指标定义的强类型计数器 / 双向计数器。 */
export type SchemaTelemetryCounter<Definition extends TelemetryMetricDefinition> = {
	add<const Attributes extends MetricAttributes<Definition> = MetricAttributes<Definition>>(
		value: number,
		...args: MeasurementArguments<Definition, Attributes>
	): void;
};

/** 绑定到 Schema 指标定义的强类型直方图（支持可选 `context?: TelemetryContext`）。 */
export type SchemaTelemetryHistogram<Definition extends TelemetryMetricDefinition> = {
	record<const Attributes extends MetricAttributes<Definition> = MetricAttributes<Definition>>(
		value: number,
		...args: [...MeasurementArguments<Definition, Attributes>, context?: TelemetryContext]
	): void;
};

/** 绑定到一组 Schema 的强类型指标工厂接口。 */
export type TypedTelemetryMetrics<Schemas extends TelemetrySchemaTuple> = {
	counter<Name extends MetricNames<Schemas[number], "counter">>(
		name: Name,
	): SchemaTelemetryCounter<MetricByName<Schemas[number], Name>>;
	upDownCounter<Name extends MetricNames<Schemas[number], "upDownCounter">>(
		name: Name,
	): SchemaTelemetryCounter<MetricByName<Schemas[number], Name>>;
	histogram<Name extends MetricNames<Schemas[number], "histogram">>(
		name: Name,
	): SchemaTelemetryHistogram<MetricByName<Schemas[number], Name>>;
};

/**
 * 将底层 `TelemetryMetrics` 绑定到一份或多份 Schema 的指标词表。
 *
 * 行为要求：
 * 1. 先遍历 `schemas` 收集所有 `schema.metrics` 到 `definitions: Map<string, TelemetryMetricDefinition>`；
 * 2. 对 `counter(name)`、`upDownCounter(name)`、`histogram(name)` 分别做按名懒缓存（`Map`），
 *    首次访问时从 `definitions` 取出 `description`、`unit`（以及直方图的 `boundaries`）透传给底层 `metrics` 工厂。
 */
export function createTypedMetrics<const Schemas extends TelemetrySchemaTuple>(
	metrics: TelemetryMetrics,
	schemas: Schemas &
		([DuplicateMetricNames<Schemas>] extends [never]
			? unknown
			: { readonly "duplicate telemetry metric names": DuplicateMetricNames<Schemas> }),
): TypedTelemetryMetrics<Schemas> {
	const definitions = new Map<string, TelemetryMetricDefinition>();
	for (const schema of schemas) {
		if (!schema.metrics) continue;
		for (const [name, def] of Object.entries(schema.metrics)) {
			definitions.set(name, def);
		}
	}

	const counters = new Map<string, TelemetryCounter>();
	const upDownCounters = new Map<string, TelemetryUpDownCounter>();
	const histograms = new Map<string, TelemetryHistogram>();

	return {
		counter(name) {
			let inst = counters.get(name);
			if (!inst) {
				const def = definitions.get(name);
				inst = metrics.counter(name, {
					description: def?.description,
					unit: def?.unit,
				});
				counters.set(name, inst);
			}
			return inst as never;
		},
		upDownCounter(name) {
			let inst = upDownCounters.get(name);
			if (!inst) {
				const def = definitions.get(name);
				inst = metrics.upDownCounter(name, {
					description: def?.description,
					unit: def?.unit,
				});
				upDownCounters.set(name, inst);
			}
			return inst as never;
		},
		histogram(name) {
			let inst = histograms.get(name);
			if (!inst) {
				const def = definitions.get(name);
				inst = metrics.histogram(name, {
					description: def?.description,
					unit: def?.unit,
					boundaries: def?.kind === "histogram" ? def.boundaries : undefined,
				});
				histograms.set(name, inst);
			}
			return inst as never;
		},
	};
}
