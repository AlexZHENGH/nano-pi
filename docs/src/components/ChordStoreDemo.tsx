import { runChordStoreRecoveryDemo, runChordStoreTableDemo } from "../demos/chord-store.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 10.3 的 SQLite 持久化文档重启恢复，以及结构化表原子更新与游标分页。 */
export default function ChordStoreDemo() {
	return (
		<TerminalDemo
			label="Chord SQLite 存储与持久化恢复演示"
			height="15.5rem"
			actions={[
				{
					label: "重启恢复",
					run: async (writeLine) => {
						await runChordStoreRecoveryDemo(writeLine);
					},
				},
				{
					label: "表与游标分页",
					run: async (writeLine) => {
						await runChordStoreTableDemo(writeLine);
					},
				},
			]}
		/>
	);
}
