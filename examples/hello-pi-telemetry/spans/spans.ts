import {
	InMemoryTelemetryContext,
	type TelemetryCarrier,
	type TelemetrySpan,
} from "@earendil-works/pi-telemetry";
import { renderTrace } from "@earendil-works/pi-telemetry/render";

// ============================================================================
// 示范部分：Agent 回合追踪（父子嵌套、事件、错误状态、跨边界传播与树形渲染）
// ============================================================================

/** `runTurnTraceDemo()` 的结构化运行结果。 */
export type TurnTraceDemoResult = {
	/** 整次回合对应的 Trace ID。 */
	traceId: string;
	/** 按开始时间记录的全部 Span 名称。 */
	spanNames: string[];
	/** 状态为 `"error"` 的 Span 数量。 */
	errorSpanCount: number;
	/** `inject()` 产出的传播载体键名列表。 */
	carrierKeys: string[];
	/** `renderTrace()` 渲染出的时间线森林文本。 */
	rendered: string;
};

/** 模拟将 `TelemetryCarrier` 经 JSON 边界传给远端 Worker 后，在远端恢复父上下文并记录子 Span。 */
async function runSimulatedWorker(
	telemetry: InMemoryTelemetryContext,
	wireCarrier: TelemetryCarrier | undefined,
): Promise<void> {
	const remoteParent = telemetry.extract(wireCarrier);
	await remoteParent.startSpan(
		{
			name: "worker.exec",
			attributes: { worker: "sandbox-1" },
		},
		async (workerSpan) => {
			workerSpan.addEvent("process_spawned", { pid: 4096 });
			workerSpan.setAttributes({ exit_code: 0 });
		},
	);
}

/**
 * 示范：用 `InMemoryTelemetryContext` 记录一次完整的 Agent 回合链路并调用 `renderTrace()` 渲染。
 */
export async function runTurnTraceDemo(): Promise<TurnTraceDemoResult> {
	const telemetry = new InMemoryTelemetryContext();
	let carrierKeys: string[] = [];

	await telemetry.startSpan(
		{
			name: "agent.turn",
			attributes: { session: "S1", turn: 1 },
		},
		async (turnSpan) => {
			// 1. 子 Span：模拟模型推理，记录首字事件与结束后的 Token 属性。
			await turnSpan.startSpan(
				{
					name: "llm.request",
					attributes: { model: "mock-sonnet" },
				},
				async (llmSpan) => {
					llmSpan.addEvent("first_token", { chunk_bytes: 16 });
					llmSpan.setAttributes({ output_tokens: 42 });
				},
			);

			// 2. 子 Span：模拟工具首次执行失败——回调抛错时，适配器会自动标记 status: "error"。
			try {
				await turnSpan.startSpan(
					{
						name: "tool.exec",
						attributes: { tool: "shell", attempt: 1 },
					},
					async () => {
						throw new Error("命令退出码 1");
					},
				);
			} catch {
				// 业务侧捕获错误并进入重试分支，Span 的错误状态已被自动保留。
			}

			// 3. 子 Span：模拟重试并通过 `inject()` / `extract()` 跨越进程或 Worker 边界传播上下文。
			await turnSpan.startSpan(
				{
					name: "tool.exec",
					attributes: { tool: "shell", attempt: 2 },
				},
				async (retrySpan) => {
					const carrier = telemetry.inject(retrySpan);
					carrierKeys = Object.keys(carrier ?? {});
					// 模拟跨进程 JSON 序列化传递载体。
					const wireCarrier = carrier
						? (JSON.parse(JSON.stringify(carrier)) as TelemetryCarrier)
						: undefined;
					await runSimulatedWorker(telemetry, wireCarrier);
					retrySpan.setAttributes({ ok: true });
				},
			);
		},
	);

	const { traces } = await telemetry.findTraces();
	const trace = traces[0];
	const rendered = renderTrace(trace.spans);

	return {
		traceId: trace.traceId,
		spanNames: trace.spans.map((span) => span.name),
		errorSpanCount: trace.spans.filter((span) => span.status.status === "error")
			.length,
		carrierKeys,
		rendered,
	};
}

// ============================================================================
// 练习部分：跨边界传播 + 跨 Trace 因果关联（addLink）
// ============================================================================

/** `runLinkedBatchExercise()` 的结构化运行结果。 */
export type LinkedBatchExerciseResult = {
	/** 产生的独立 Trace 数量（预期为 2：`session.request` 一条，`audit.flush` 独立一条）。 */
	traceCount: number;
	/** 关联了主 Span 的目标 Span 名称（预期为 `"audit.flush"`）。 */
	linkedSpanName: string;
	/** `audit.flush` 中 link 指向的目标 Trace ID（应等于 `session.request` 的 `traceId`）。 */
	linkTargetTraceId: string;
	/** 主流程 Trace ID。 */
	mainTraceId: string;
	/** `renderTrace()` 渲染出的完整森林文本。 */
	rendered: string;
};

/**
 * 练习：串联 `inject()`/`extract()` 跨边界传播与 `addLink()` 跨 Trace 因果关联。
 *
 * 行为要求：
 * 1. 创建 `InMemoryTelemetryContext`，启动根 Span `"session.request"`（`attributes: { session: "S2" }`），
 *    在回调内保存 `mainSpan` 引用并用 `telemetry.inject(mainSpan)` 导出 `carrier`；
 * 2. 用 `telemetry.extract(carrier)` 恢复父上下文并启动子 Span `"worker.job"`（`attributes: { job: "index-files" }`），
 *    记录事件 `addEvent("indexed", { files: 3 })` 与属性 `setAttributes({ ok: true })`；
 * 3. 在 `"session.request"` 结束后，直接在根 `telemetry` 上启动一条**独立的新 Trace** `"audit.flush"`
 *    （`attributes: { target: "sqlite" }`），并调用
 *    `auditSpan.addLink({ context: mainSpan, attributes: { reason: "follow_up" } })` 建立跨 Trace 关联；
 * 4. 调用 `await telemetry.findTraces()` 收集所有 Trace，用 `renderTrace()` 渲染全部 Span 并返回结果。
 */
export async function runLinkedBatchExercise(): Promise<LinkedBatchExerciseResult> {
	const telemetry = new InMemoryTelemetryContext();
	let mainSpanRef: TelemetrySpan | undefined;

	// 1. 记录主流程 Span，并通过 `inject()` / `extract()` 模拟跨边界派生子 Span。
	await telemetry.startSpan(
		{
			name: "session.request",
			attributes: { session: "S2" },
		},
		async (mainSpan) => {
			mainSpanRef = mainSpan;
			const carrier = telemetry.inject(mainSpan);
			const remoteParent = telemetry.extract(carrier);
			await remoteParent.startSpan(
				{
					name: "worker.job",
					attributes: { job: "index-files" },
				},
				async (workerSpan) => {
					workerSpan.addEvent("indexed", { files: 3 });
					workerSpan.setAttributes({ ok: true });
				},
			);
		},
	);

	// 2. 在根 `telemetry` 上另起一条独立 Trace，用 `addLink()` 因果关联已结束的主 Span。
	await telemetry.startSpan(
		{
			name: "audit.flush",
			attributes: { target: "sqlite" },
		},
		async (auditSpan) => {
			if (mainSpanRef) {
				auditSpan.addLink({
					context: mainSpanRef,
					attributes: { reason: "follow_up" },
				});
			}
		},
	);

	// 3. 查询全部 Trace，提取跨 Trace link 目标并渲染完整森林。
	const { traces } = await telemetry.findTraces();
	const allSpans = traces.flatMap((trace) => trace.spans);
	const mainTrace = traces.find((trace) =>
		trace.spans.some((span) => span.name === "session.request"),
	);
	const auditSpan = allSpans.find((span) => span.name === "audit.flush");

	return {
		traceCount: traces.length,
		linkedSpanName: auditSpan?.name ?? "",
		linkTargetTraceId: auditSpan?.links[0]?.traceId ?? "",
		mainTraceId: mainTrace?.traceId ?? "",
		rendered: renderTrace(allSpans),
	};
}
