import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { emptyPluginConfigSchema } from "openclaw/plugin-sdk";
import { qqPlugin } from "./src/channel.js";
import { setQQRuntime } from "./src/runtime.js";

export { monitorQQProvider } from "./src/monitor.js";
export { sendQQMessage } from "./src/send.js";
export { probeQQ } from "./src/probe.js";
export { qqPlugin } from "./src/channel.js";

const plugin = {
  id: "qq",
  name: "QQ",
  description: "QQ Bot channel plugin",
  configSchema: emptyPluginConfigSchema(),
  register(api: OpenClawPluginApi) {
    setQQRuntime(api.runtime);
    api.registerChannel({ plugin: qqPlugin });
  },
};

export default plugin;
