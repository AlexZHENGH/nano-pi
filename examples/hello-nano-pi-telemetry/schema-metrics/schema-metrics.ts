import {
	createTypedMetrics,
	createTypedSpanStarter,
	defineTelemetrySchema,
	InMemoryTelemetryContext,
	NOOP_TELEMETRY_CONTEXT,
	NOOP_TELEMETRY_METRICS,
	type TelemetryContext,
} from "nano-pi-telemetry";

// ============================================================================
// 对照示例：复刻 12.2 的 AgentTelemetrySchema 与 BatchTelemetrySchema 场景
// ============================================================================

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

export type TypedTurnResult = {
	readonly session: string;
	readonly totalTokens: number;
	readonly toolOutputs: string[];
};

/** 复刻 `12.2` 的强类型 Agent 回合埋点函数。 */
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
						toolDuration.record(18, { tool: "read_file" }, toolSpan);
					},
				);

				tokensCounter.add(120, { direction: "input" });
				tokensCounter.add(45, { direction: "output" });
				const totalTokens = 165;
				turnSpan.setAttributes({ total_tokens: totalTokens });

				return { session, totalTokens, toolOutputs };
			} finally {
				inflight.add(-1, { mode });
			}
		},
	);
}

/** 运行 `InMemory` 与 `NOOP` 双模式对照示范。 */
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
		histogramUnit: measurements.find((m) => m.name === "tool.duration_ms")
			?.unit,
		histogramBoundaries: measurements.find((m) => m.name === "tool.duration_ms")
			?.boundaries,
	};
}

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

export type BatchWorkItem = {
	readonly id: string;
	readonly kind: "file" | "shell";
	readonly latencyMs: number;
	readonly bytes: number;
};

/** 复刻 `12.2` 的批处理类型化埋点函数。 */
export async function runToolBatchMetrics(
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
