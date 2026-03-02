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
    return { channel: "qq", messageId: result.messageId };
  },
  sendMedia: async ({ cfg, to, text, accountId }) => {
    if (text?.trim()) {
      const result = await sendQQMessage({
        cfg,
        to,
        text,
        accountId: accountId ?? undefined,
      });
      return { channel: "qq", messageId: result.messageId };
    }
    return { channel: "qq", messageId: "" };
  },
};
