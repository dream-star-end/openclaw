import type { ClawdbotConfig } from "openclaw/plugin-sdk";
import { resolveQQAccount } from "./accounts.js";
import { getOrCreateClient } from "./api-client.js";
import { parseQQTarget } from "./targets.js";
import type { QQSendResult } from "./types.js";

/**
 * Per-msgId sequence counter for passive replies.
 * QQ requires unique (msg_id, msg_seq) pairs; each chunk reply increments msg_seq.
 * Entries are evicted after 10 minutes to avoid unbounded growth.
 */
const msgSeqCounters = new Map<string, { seq: number; ts: number }>();
const MSG_SEQ_TTL_MS = 10 * 60 * 1000;

function nextMsgSeq(msgId: string): number {
  const now = Date.now();
  // Evict stale entries periodically
  if (msgSeqCounters.size > 500) {
    for (const [key, entry] of msgSeqCounters) {
      if (now - entry.ts > MSG_SEQ_TTL_MS) msgSeqCounters.delete(key);
    }
  }
  const existing = msgSeqCounters.get(msgId);
  if (existing && now - existing.ts < MSG_SEQ_TTL_MS) {
    existing.seq += 1;
    existing.ts = now;
    return existing.seq;
  }
  msgSeqCounters.set(msgId, { seq: 1, ts: now });
  return 1;
}

export type SendQQMessageParams = {
  cfg: ClawdbotConfig;
  to: string;
  text: string;
  /** Original message ID for passive reply (strongly recommended due to rate limits) */
  replyToMsgId?: string;
  accountId?: string;
};

export async function sendQQMessage(params: SendQQMessageParams): Promise<QQSendResult> {
  const { cfg, to, text, replyToMsgId, accountId } = params;
  const account = resolveQQAccount({ cfg, accountId });
  if (!account.configured || !account.appId || !account.appSecret) {
    throw new Error(`QQ account "${account.accountId}" not configured`);
  }

  const client = getOrCreateClient({
    appId: account.appId,
    appSecret: account.appSecret,
    sandbox: account.config?.sandbox,
  });

  const target = parseQQTarget(to);
  if (!target) {
    throw new Error(`Invalid QQ target: ${to}`);
  }

  const msgSeq = replyToMsgId ? nextMsgSeq(replyToMsgId) : 1;

  if (target.type === "group") {
    const res = await client.sendGroupMessage(target.id, {
      content: text,
      msgId: replyToMsgId,
      msgSeq,
    });
    return { messageId: res.id ?? "" };
  }

  const res = await client.sendC2CMessage(target.id, {
    content: text,
    msgId: replyToMsgId,
    msgSeq,
  });
  return { messageId: res.id ?? "" };
}
