import {
	createTypedMetrics,
	createTypedSpanStarter,
	defineTelemetrySchema,
	InMemoryTelemetryContext,
	NOOP_TELEMETRY_CONTEXT,
	NOOP_TELEMETRY_METRICS,
	type TelemetryContext,
} from "@earendil-works/pi-telemetry";

// ============================================================================
// 示范部分：AgentTelemetrySchema + createTypedSpanStarter + createTypedMetrics
// ============================================================================

/**
 * Agent 回合与工具执行的类型化遥测 Schema。
 *
 * `defineTelemetrySchema()` 是编译期类型恒等函数：零运行时校验开销，
 * 但会让 `createTypedSpanStarter()` 与 `createTypedMetrics()` 精确约束所有 Span 名、属性枚举与指标名。
 */
export const AgentTelemetrySchema = defineTelemetrySchema({
	version: 1,
	spans: {
		"agent.turn": {
			description: "一次完整的 Agent 交互回合",
			parents: { kind: "root_or_external" },
			startAttributes: {
				session: { description: "会话 ID", type: "string", required: true },
				mode: {
					description: "运行模式",
					type: "string",
					values: ["interactive", "headless"],
					required: true,
				},
			},
			endAttributes: {
				total_tokens: { description: "本回合总 Token 数", type: "number" },
			},
			status: { default: "ok", errorWhen: "回合执行抛错" },
		},
		"tool.run": {
			description: "单次工具调用",
			parents: { kind: "spans", spans: ["agent.turn"] },
			startAttributes: {
				tool: { description: "工具名", type: "string", required: true },
			},
			endAttributes: {
				exit_code: { description: "工具退出码", type: "number" },
			},
			events: {
				retry: {
					description: "工具重试事件",
					attributes: {
						attempt: {
							description: "重试次数",
							type: "number",
							required: true,
						},
					},
				},
			},
			status: { default: "ok", errorWhen: "工具执行失败" },
		},
	},
	metrics: {
		"agent.tokens": {
			kind: "counter",
			description: "累计消耗 Token 数",
			unit: "tokens",
			attributes: {
				direction: {
					description: "输入或输出方向",
					type: "string",
					values: ["input", "output"],
					required: true,
					cardinality: "low",
				},
			},
		},
		"agent.inflight_turns": {
			kind: "upDownCounter",
			description: "当前并发进行中的回合数",
			attributes: {
				mode: {
					description: "运行模式",
					type: "string",
					values: ["interactive", "headless"],
					required: true,
					cardinality: "low",
				},
			},
		},
		"tool.duration_ms": {
			kind: "histogram",
			description: "工具执行耗时分布",
			unit: "ms",
			boundaries: [10, 50, 200],
			attributes: {
				tool: {
					description: "工具名",
					type: "string",
					required: true,
					cardinality: "low",
				},
			},
		},
	},
});

/** 示范业务函数返回值。 */
export type TypedTurnResult = {
	readonly session: string;
	readonly totalTokens: number;
	readonly toolOutputs: string[];
};

/**
 * 示范：同一份带类型化埋点的业务函数，可无缝注入 `InMemoryTelemetryContext` 或 `NOOP_TELEMETRY_CONTEXT`。
 */
export async function runTypedAgentTurn(
	session: string,
	mode: "interactive" | "headless",
	telemetry: TelemetryContext = NOOP_TELEMETRY_CONTEXT,
): Promise<TypedTurnResult> {
	const startSpan = createTypedSpanStarter(telemetry, [AgentTelemetrySchema]);
	const metrics = createTypedMetrics(
		telemetry.metrics ?? NOOP_TELEMETRY_METRICS,
		[AgentTelemetrySchema],
	);

	const tokensCounter = metrics.counter("agent.tokens");
	const inflight = metrics.upDownCounter("agent.inflight_turns");
	const toolDuration = metrics.histogram("tool.duration_ms");

	return startSpan(
		"agent.turn",
		{ session, mode },
		async (turnSpan, startChildSpan) => {
			inflight.add(1, { mode });
			try {
				const toolOutputs: string[] = [];

				await startChildSpan(
					"tool.run",
					{ tool: "read_file" },
					async (toolSpan) => {
						toolSpan.addEvent("retry", { attempt: 1 });
						toolOutputs.push("README.md:42 lines");
						toolSpan.setAttributes({ exit_code: 0 });
						// 记录直方图时传入当前 `toolSpan`，把测量值关联到对应 Span 的上下文载体。
						toolDuration.record(18, { tool: "read_file" }, toolSpan);
					},
				);

				tokensCounter.add(120, { direction: "input" });
				tokensCounter.add(45, { direction: "output" });
				const totalTokens = 165;
				turnSpan.setAttributes({ total_tokens: totalTokens });

				return { session, totalTokens, toolOutputs };
			} finally {
				// 在 finally 中对称减 1，保证无论成功还是抛错，进行中计数最终归零。
				inflight.add(-1, { mode });
			}
		},
	);
}

/** 运行示范并返回 InMemory 与 NOOP 两种模式的结构化对照结果。 */
export async function runTypedTelemetryDemo() {
	const memory = new InMemoryTelemetryContext();
	const memoryResult = await runTypedAgentTurn("S1", "interactive", memory);
	const noopResult = await runTypedAgentTurn(
		"S1",
		"headless",
		NOOP_TELEMETRY_CONTEXT,
	);

	const measurements = memory.getMetrics();
	const inflightNet = measurements
		.filter((m) => m.name === "agent.inflight_turns")
		.reduce((sum, m) => sum + m.value, 0);

	return {
		memoryResult,
		noopResult,
		spanNames: memory.getSpans().map((s) => s.name),
		measurementCount: measurements.length,
		inflightNet,
		histogramHasContext: measurements.some(
			(m) => m.name === "tool.duration_ms" && m.context !== null,
		),
	};
}

// ============================================================================
// 练习部分：BatchTelemetrySchema（批量工具处理的类型化埋点与双模式运行）
// ============================================================================

/** 练习用批处理遥测 Schema。 */
export const BatchTelemetrySchema = defineTelemetrySchema({
	version: 1,
	spans: {
		"batch.run": {
			description: "一次工具批处理",
			parents: { kind: "root_or_external" },
			startAttributes: {
				batch_size: {
					description: "批次条目数",
					type: "number",
					required: true,
				},
			},
			endAttributes: {
				succeeded: { description: "成功条目数", type: "number" },
			},
			status: { default: "ok", errorWhen: "批处理失败" },
		},
		"batch.item": {
			description: "单个批处理条目",
			parents: { kind: "spans", spans: ["batch.run"] },
			startAttributes: {
				item_id: { description: "条目 ID", type: "string", required: true },
			},
			endAttributes: {
				bytes: { description: "处理字节数", type: "number" },
			},
			status: { default: "ok", errorWhen: "条目处理失败" },
		},
	},
	metrics: {
		"batch.items": {
			kind: "counter",
			description: "已处理条目总数",
			attributes: {
				outcome: {
					description: "处理结果",
					type: "string",
					values: ["ok", "error"],
					required: true,
					cardinality: "low",
				},
			},
		},
		"batch.active": {
			kind: "upDownCounter",
			description: "正在处理的活跃批次数",
			attributes: {},
		},
		"batch.latency_ms": {
			kind: "histogram",
			description: "单条目处理耗时",
			unit: "ms",
			boundaries: [5, 25, 100],
			attributes: {
				kind: {
					description: "条目类型",
					type: "string",
					values: ["file", "shell"],
					required: true,
					cardinality: "low",
				},
			},
		},
	},
});

/** 批处理输入条目。 */
export type BatchWorkItem = {
	readonly id: string;
	readonly kind: "file" | "shell";
	readonly latencyMs: number;
	readonly bytes: number;
};

/**
 * 练习：为批处理函数接入 `BatchTelemetrySchema` 的强类型 Span 与 3 类指标。
 *
 * 行为要求：
 * 1. 用 `createTypedSpanStarter(telemetry, [BatchTelemetrySchema])` 与
 *    `createTypedMetrics(telemetry.metrics ?? NOOP_TELEMETRY_METRICS, [BatchTelemetrySchema])` 创建埋点入口；
 * 2. 启动根 Span `"batch.run"`（`{ batch_size: items.length }`），进入后给 `"batch.active"` 加 `1`，
 *    并在 `finally` 中对称减 `1`；
 * 3. 遍历 `items`，为每条启动子 Span `"batch.item"`（`{ item_id: item.id }`）：
 *    - 设置结束属性 `{ bytes: item.bytes }`；
 *    - 调用 `itemsCounter.add(1, { outcome: "ok" })`；
 *    - 调用 `latencyHistogram.record(item.latencyMs, { kind: item.kind }, itemSpan)`（传入 `itemSpan` 关联上下文）；
 * 4. 在 `"batch.run"` 结束前设置 `{ succeeded: items.length }`，返回累计 `totalBytes`。
 */
export async function runToolBatchMetricsExercise(
	items: readonly BatchWorkItem[],
	telemetry: TelemetryContext = NOOP_TELEMETRY_CONTEXT,
): Promise<{ readonly processed: number; readonly totalBytes: number }> {
	const startSpan = createTypedSpanStarter(telemetry, [BatchTelemetrySchema]);
	const metrics = createTypedMetrics(
		telemetry.metrics ?? NOOP_TELEMETRY_METRICS,
		[BatchTelemetrySchema],
	);

	const itemsCounter = metrics.counter("batch.items");
	const activeCounter = metrics.upDownCounter("batch.active");
	const latencyHistogram = metrics.histogram("batch.latency_ms");

	return startSpan(
		"batch.run",
		{ batch_size: items.length },
		async (batchSpan, startChildSpan) => {
			activeCounter.add(1);
			try {
				let totalBytes = 0;
				for (const item of items) {
					await startChildSpan(
						"batch.item",
						{ item_id: item.id },
						async (itemSpan) => {
							totalBytes += item.bytes;
							itemSpan.setAttributes({ bytes: item.bytes });
							itemsCounter.add(1, { outcome: "ok" });
							latencyHistogram.record(
								item.latencyMs,
								{ kind: item.kind },
								itemSpan,
							);
						},
					);
				}
				batchSpan.setAttributes({ succeeded: items.length });
				return { processed: items.length, totalBytes };
			} finally {
				activeCounter.add(-1);
			}
		},
	);
}
