import type { BaseProbeResult } from "openclaw/plugin-sdk";
import type { QQConfigSchema, z } from "./config-schema.js";

export type QQConfig = z.infer<typeof QQConfigSchema>;

export type ResolvedQQAccount = {
  accountId: string;
  enabled: boolean;
  configured: boolean;
  name?: string;
  appId?: string;
  appSecret?: string;
  config: QQConfig;
};

export type QQMessageContext = {
  /** Original message ID (used for passive replies) */
  msgId: string;
  /** Sender openid (C2C) or member_openid (group) */
  senderOpenId: string;
  /** Group openid (only for group messages) */
  groupOpenId?: string;
  /** "c2c" or "group" */
  chatType: "c2c" | "group";
  /** Message text content */
  content: string;
  /** ISO timestamp */
  timestamp: string;
};

export type QQSendResult = {
  messageId?: string;
};

export type QQProbeResult = BaseProbeResult<string> & {
  appId?: string;
};

/** QQ WebSocket event payload wrapper */
export type QQWSPayload = {
  op: number;
  d?: Record<string, unknown>;
  s?: number;
  t?: string;
  id?: string;
};

/** QQ C2C message event data */
export type QQC2CMessageEvent = {
  id: string;
  author: { user_openid: string };
  content: string;
  timestamp: string;
  attachments?: Array<{ content_type: string; url: string }>;
};

/** QQ Group @bot message event data */
export type QQGroupMessageEvent = {
  id: string;
  author: { member_openid: string };
  content: string;
  group_openid: string;
  timestamp: string;
  attachments?: Array<{ content_type: string; url: string }>;
};
