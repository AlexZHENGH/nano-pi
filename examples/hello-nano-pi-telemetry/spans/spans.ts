import {
	InMemoryTelemetryContext,
	type TelemetryCarrier,
	type TelemetrySpan,
} from "nano-pi-telemetry";
import { renderTrace } from "nano-pi-telemetry/render";

// ============================================================================
// 对照示例：复刻 12.1 的回合追踪与跨 Trace 关联场景
// ============================================================================

/** `runTurnTraceDemo()` 的结构化运行结果。 */
export type TurnTraceDemoResult = {
	traceId: string;
	spanNames: string[];
	errorSpanCount: number;
	carrierKeys: string[];
	rendered: string;
};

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

/** 复刻 `12.1` 的 Agent 回合追踪示范。 */
export async function runTurnTraceDemo(): Promise<TurnTraceDemoResult> {
	const telemetry = new InMemoryTelemetryContext();
	let carrierKeys: string[] = [];

	await telemetry.startSpan(
		{
			name: "agent.turn",
			attributes: { session: "S1", turn: 1 },
		},
		async (turnSpan) => {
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
			} catch {}

			await turnSpan.startSpan(
				{
					name: "tool.exec",
					attributes: { tool: "shell", attempt: 2 },
				},
				async (retrySpan) => {
					const carrier = telemetry.inject(retrySpan);
					carrierKeys = Object.keys(carrier ?? {});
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

/** `runLinkedBatchDemo()` 的结构化运行结果。 */
export type LinkedBatchResult = {
	traceCount: number;
	linkedSpanName: string;
	linkTargetTraceId: string;
	mainTraceId: string;
	rendered: string;
};

/** 复刻 `12.1` 的跨边界传播 + 跨 Trace `addLink()` 场景。 */
export async function runLinkedBatchDemo(): Promise<LinkedBatchResult> {
	const telemetry = new InMemoryTelemetryContext();
	let mainSpanRef: TelemetrySpan | undefined;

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
