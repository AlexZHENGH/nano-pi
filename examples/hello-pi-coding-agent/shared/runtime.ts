import type { CredentialStore, Provider } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

/** 内存空凭据存储，避免离线测试和本地示例读写用户的 `~/.pi/agent/auth.json`。 */
const emptyCredentials: CredentialStore = {
	read: async () => undefined,
	list: async () => [],
	modify: async (_providerId, fn) => fn(undefined),
	delete: async () => {},
};

/**
 * 创建一个不依赖磁盘 `auth.json` / `models.json`、不访问外网模型目录的隔离 `ModelRuntime`，
 * 并注册传入的 `provider`（测试时传入 Faux provider，本地运行可传入兼容 OpenAI 的 provider）。
 */
export async function createProviderRuntime(
	provider: Provider,
): Promise<ModelRuntime> {
	const runtime = await ModelRuntime.create({
		credentials: emptyCredentials,
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	runtime.registerNativeProvider(provider);
	return runtime;
}
