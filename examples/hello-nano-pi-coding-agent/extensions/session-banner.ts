import type { ExtensionAPI } from "nano-pi-coding-agent";

/**
 * 启动横幅扩展（单向 UI 能力演示）：
 * - 当宿主绑定了 UI（`ctx.hasUI === true`）时，写入状态栏并推送一条 info 通知；
 * - 在纯 SDK / `print` 模式下（`ctx.hasUI === false`），自动静默跳过。
 */
export default function sessionBannerExtension(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) {
			return;
		}
		ctx.ui.setStatus("nano-pi", "nano-pi 守卫已启用");
		ctx.ui.notify("欢迎进入 nano-pi 会话（安全守卫已启用）", "info");
	});
}
