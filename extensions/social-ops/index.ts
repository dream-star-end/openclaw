import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { emptyPluginConfigSchema } from "openclaw/plugin-sdk";
import { createBilibiliAdapter } from "./src/adapters/bilibili.js";
import { createDouyinAdapter } from "./src/adapters/douyin.js";
import { createWechatMpAdapter } from "./src/adapters/wechat-mp.js";
import { createWeiboAdapter } from "./src/adapters/weibo.js";
import { createXiaohongshuAdapter } from "./src/adapters/xiaohongshu.js";
import { createZhihuAdapter } from "./src/adapters/zhihu.js";
import { createZsxqAdapter } from "./src/adapters/zsxq.js";
import { createComposioAdapter, discoverComposioConnections } from "./src/composio-adapter.js";
import { createPipelineTool } from "./src/pipeline-tool.js";
import { createSocialTool } from "./src/social-tool.js";
import type { PlatformAdapter } from "./src/types.js";

function buildStaticAdapters(): Map<string, PlatformAdapter> {
  const adapters = new Map<string, PlatformAdapter>();
  const all = [
    createZsxqAdapter(),
    createWechatMpAdapter(),
    createWeiboAdapter(),
    createXiaohongshuAdapter(),
    createZhihuAdapter(),
    createDouyinAdapter(),
    createBilibiliAdapter(),
  ];
  for (const a of all) {
    adapters.set(a.id, a);
  }
  return adapters;
}

let composioDiscovered = false;

async function discoverComposio(
  adapters: Map<string, PlatformAdapter>,
  pluginConfig?: Record<string, unknown>,
): Promise<void> {
  if (composioDiscovered) return;
  composioDiscovered = true;

  const composioCfg = pluginConfig?.composio as Record<string, unknown> | undefined;
  const apiKey =
    process.env.COMPOSIO_API_KEY ??
    (typeof composioCfg?.apiKey === "string" ? composioCfg.apiKey : undefined);
  if (!apiKey) return;

  try {
    const connections = await discoverComposioConnections(apiKey);
    for (const conn of connections) {
      const adapter = createComposioAdapter(conn, apiKey);
      if (!adapters.has(adapter.id)) {
        adapters.set(adapter.id, adapter);
      }
    }
  } catch (err) {
    console.warn(
      `[social-ops] Composio discovery failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

const plugin = {
  id: "social-ops",
  name: "Social Ops",
  description: "Multi-platform social media operations (publish, monitor, engage)",
  configSchema: emptyPluginConfigSchema(),
  register(api: OpenClawPluginApi) {
    const adapters = buildStaticAdapters();
    const tool = createSocialTool(adapters);

    const originalExecute = tool.execute;
    tool.execute = async (toolCallId: string, args: unknown) => {
      await discoverComposio(adapters, api.pluginConfig);
      return originalExecute(toolCallId, args);
    };

    api.registerTool(tool, { name: "social" });
    api.registerTool(createPipelineTool(), { name: "social_pipeline" });
  },
};

export default plugin;
