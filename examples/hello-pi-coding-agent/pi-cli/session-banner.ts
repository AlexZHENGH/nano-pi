import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * 启动通知扩展（单向 UI 演示）：
 * - 在 `interactive` 模式下：写入底部状态栏并弹出 info 通知；
 * - 在 `print` 模式 / 纯 SDK 下：`ctx.hasUI === false`，自动静默跳过；
 * - 在 `rpc` 模式下：`ctx.hasUI === true`，转为 `extension_ui_request` NDJSON 帧推送给宿主进程。
 */
export default function sessionBannerExtension(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) {
			return;
		}
		ctx.ui.setStatus("nano-pi", "nano-pi 守卫已启用");
		ctx.ui.notify("欢迎进入 nano-pi 演示会话（安全守卫已启用）", "info");
	});
}
