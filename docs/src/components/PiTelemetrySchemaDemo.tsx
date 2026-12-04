import {
	runTelemetrySchemaMemoryDemo,
	runTelemetrySchemaNoopDemo,
} from "../demos/pi-telemetry-schema.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 12.2 的类型化遥测 Schema、3 类指标与 NOOP 零开销模式对比。 */
export default function PiTelemetrySchemaDemo() {
	return (
		<TerminalDemo
			label="pi-telemetry 类型化 Schema 与指标演示"
			height="14rem"
			actions={[
				{
					label: "InMemory 记录",
					run: async (writeLine) => {
						await runTelemetrySchemaMemoryDemo(writeLine);
					},
				},
				{
					label: "NOOP 零开销",
					run: async (writeLine) => {
						await runTelemetrySchemaNoopDemo(writeLine);
					},
				},
			]}
		/>
	);
}
