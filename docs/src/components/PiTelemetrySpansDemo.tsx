import { runTelemetryLinkDemo, runTelemetryTurnDemo } from "../demos/pi-telemetry-spans.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 12.1 的 Span 时间线森林渲染与跨 Trace addLink 关联。 */
export default function PiTelemetrySpansDemo() {
	return (
		<TerminalDemo
			label="pi-telemetry Span 与树形渲染演示"
			height="15rem"
			actions={[
				{
					label: "回合追踪树",
					run: async (writeLine) => {
						await runTelemetryTurnDemo(writeLine);
					},
				},
				{
					label: "跨 Trace 关联",
					run: async (writeLine) => {
						await runTelemetryLinkDemo(writeLine);
					},
				},
			]}
		/>
	);
}
