import {
	runTelemetrySqliteQueryDemo,
	runTelemetrySqliteWriteDemo,
} from "../demos/pi-telemetry-sqlite.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 12.3 的 SQLite 遥测落盘与只读离线诊断查询。 */
export default function PiTelemetrySqliteDemo() {
	return (
		<TerminalDemo
			label="chord/telemetry-sqlite 落盘与查询演示"
			height="15rem"
			actions={[
				{
					label: "写入并刷盘",
					run: async (writeLine) => {
						await runTelemetrySqliteWriteDemo(writeLine);
					},
				},
				{
					label: "只读诊断查询",
					run: async (writeLine) => {
						await runTelemetrySqliteQueryDemo(writeLine);
					},
				},
			]}
		/>
	);
}
