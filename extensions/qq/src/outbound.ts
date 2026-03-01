import type { ChannelOutboundAdapter } from "openclaw/plugin-sdk";
import { getQQRuntime } from "./runtime.js";
import { sendQQMessage } from "./send.js";

export const qqOutbound: ChannelOutboundAdapter = {
  deliveryMode: "direct",
  chunker: (text, limit) => getQQRuntime().channel.text.chunkMarkdownText(text, limit),
  chunkerMode: "markdown",
  textChunkLimit: 2000,
  sendText: async ({ cfg, to, text, accountId }) => {
    const result = await sendQQMessage({ cfg, to, text, accountId: accountId ?? undefined });
    return { channel: "qq", ...result };
  },
  sendMedia: async ({ cfg, to, text, accountId }) => {
    // QQ media upload requires a separate file upload API; for now send text fallback
    if (text?.trim()) {
      const result = await sendQQMessage({
        cfg,
        to,
        text,
        accountId: accountId ?? undefined,
      });
      return { channel: "qq", ...result };
    }
    return { channel: "qq" };
  },
};
