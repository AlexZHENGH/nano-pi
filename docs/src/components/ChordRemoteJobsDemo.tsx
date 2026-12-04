import { runChordJobSandwichDemo, runChordRemoteViewDemo } from "../demos/chord-remote-jobs.ts";
import TerminalDemo from "./TerminalDemo.tsx";

/** 演示 10.4 的远程身份权限视图，以及后台任务的幂等去重、并发限制与中止收尾。 */
export default function ChordRemoteJobsDemo() {
	return (
		<TerminalDemo
			label="Chord 跨进程链接与后台任务演示"
			height="15.5rem"
			actions={[
				{
					label: "远程身份视图",
					run: async (writeLine) => {
						await runChordRemoteViewDemo(writeLine);
					},
				},
				{
					label: "后台作业",
					run: async (writeLine) => {
						await runChordJobSandwichDemo(writeLine);
					},
				},
			]}
		/>
	);
}
