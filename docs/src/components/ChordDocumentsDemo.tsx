import { runChordDocumentsDeltaDemo, runChordDocumentsTxDemo } from "../demos/chord-documents.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 10.2 的事务回滚、mapShared 增量派生、Watch 折叠与 Delta 差分重放。 */
export default function ChordDocumentsDemo() {
	return (
		<TerminalDemo
			label="Chord 事务文档与差分监听演示"
			height="15.5rem"
			actions={[
				{
					label: "事务与派生",
					run: async (writeLine) => {
						await runChordDocumentsTxDemo(writeLine);
					},
				},
				{
					label: "差分与监听",
					run: async (writeLine) => {
						await runChordDocumentsDeltaDemo(writeLine);
					},
				},
			]}
		/>
	);
}
