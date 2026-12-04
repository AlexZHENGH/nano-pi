import { runChordObjectsErrorDemo, runChordObjectsNormalDemo } from "../demos/chord-objects.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 10.1 的对象激活、活引用复用以及 invalid / released 两类异常拦截。 */
export default function ChordObjectsDemo() {
	return (
		<TerminalDemo
			label="Chord 合约与活引用演示"
			height="15rem"
			actions={[
				{
					label: "正常流程",
					run: async (writeLine) => {
						await runChordObjectsNormalDemo(writeLine);
					},
				},
				{
					label: "异常流程",
					run: async (writeLine) => {
						await runChordObjectsErrorDemo(writeLine);
					},
				},
			]}
		/>
	);
}
