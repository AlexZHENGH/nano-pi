import { runCompleteDemo } from "hello-pi-ai/complete-demo";
import TerminalDemo from "./TerminalDemo.tsx";

/** 在网页终端运行一次模型请求。 */
export default function PiCompleteDemo() {
	return <TerminalDemo label="pi-ai complete 演示" run={runCompleteDemo} />;
}
