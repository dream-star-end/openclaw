import type { ClawdbotConfig, RuntimeEnv, HistoryEntry } from "openclaw/plugin-sdk";
import {
  buildPendingHistoryContextFromMap,
  clearHistoryEntriesIfEnabled,
  DEFAULT_GROUP_HISTORY_LIMIT,
  recordPendingHistoryEntryIfEnabled,
  resolveOpenProviderRuntimeGroupPolicy,
  resolveDefaultGroupPolicy,
  warnMissingProviderGroupPolicyFallbackOnce,
  createReplyPrefixContext,
} from "openclaw/plugin-sdk";
import { resolveQQAccount } from "./accounts.js";
import { isQQGroupAllowed, resolveQQAllowlistMatch } from "./policy.js";
import { getQQRuntime } from "./runtime.js";
import { sendQQMessage } from "./send.js";
import type {
  QQConfig,
  QQMessageContext,
  QQC2CMessageEvent,
  QQGroupMessageEvent,
  ResolvedQQAccount,
} from "./types.js";

// Dedup: skip already-processed messages (memory-only, simple TTL map)
const processedMessages = new Map<string, number>();
const DEDUP_TTL_MS = 5 * 60 * 1000;

function isDuplicate(msgId: string): boolean {
  const now = Date.now();
  // Periodic eviction
  if (processedMessages.size > 2000) {
    for (const [key, ts] of processedMessages) {
      if (now - ts > DEDUP_TTL_MS) processedMessages.delete(key);
    }
  }
  if (processedMessages.has(msgId)) return true;
  processedMessages.set(msgId, now);
  return false;
}

export function parseC2CEvent(event: QQC2CMessageEvent): QQMessageContext {
  return {
    msgId: event.id,
    senderOpenId: event.author.user_openid,
    chatType: "c2c",
    content: (event.content ?? "").trim(),
    timestamp: event.timestamp,
  };
}

export function parseGroupEvent(event: QQGroupMessageEvent): QQMessageContext {
  return {
    msgId: event.id,
    senderOpenId: event.author.member_openid,
    groupOpenId: event.group_openid,
    chatType: "group",
    content: (event.content ?? "").trim(),
    timestamp: event.timestamp,
  };
}

export async function handleQQMessage(params: {
  cfg: ClawdbotConfig;
  ctx: QQMessageContext;
  runtime?: RuntimeEnv;
  chatHistories: Map<string, HistoryEntry[]>;
  accountId: string;
}): Promise<void> {
  const { cfg, ctx, runtime, chatHistories, accountId } = params;
  const account = resolveQQAccount({ cfg, accountId });
  const qqCfg = account.config;
  const log = runtime?.log ?? console.log;
  const error = runtime?.error ?? console.error;

  if (isDuplicate(ctx.msgId)) {
    log(`qq: skipping duplicate message ${ctx.msgId}`);
    return;
  }

  const isGroup = ctx.chatType === "group";
  const dmPolicy = qqCfg?.dmPolicy ?? "pairing";
  const configAllowFrom = qqCfg?.allowFrom ?? [];
  const useAccessGroups = cfg.commands?.useAccessGroups !== false;
  const historyLimit = Math.max(
    0,
    qqCfg?.historyLimit ?? cfg.messages?.groupChat?.historyLimit ?? DEFAULT_GROUP_HISTORY_LIMIT,
  );

  log(
    `qq[${accountId}]: received ${ctx.chatType} message from ${ctx.senderOpenId}${isGroup ? ` in group ${ctx.groupOpenId}` : ""}`,
  );

  if (isGroup) {
    const defaultGroupPolicy = resolveDefaultGroupPolicy(cfg);
    const { groupPolicy, providerMissingFallbackApplied } = resolveOpenProviderRuntimeGroupPolicy({
      providerConfigPresent: cfg.channels?.qq !== undefined,
      groupPolicy: qqCfg?.groupPolicy,
      defaultGroupPolicy,
    });
    warnMissingProviderGroupPolicyFallbackOnce({
      providerMissingFallbackApplied,
      providerKey: "qq",
      accountId,
      log,
    });

    const groupAllowFrom = qqCfg?.groupAllowFrom ?? [];
    const groupAllowed = isQQGroupAllowed({
      groupPolicy,
      allowFrom: groupAllowFrom,
      groupId: ctx.groupOpenId ?? "",
    });
    if (!groupAllowed) {
      log(`qq[${accountId}]: group ${ctx.groupOpenId} not allowed`);
      return;
    }
  }

  try {
    const core = getQQRuntime();
    const shouldComputeCommandAuthorized = core.channel.commands.shouldComputeCommandAuthorized(
      ctx.content,
      cfg,
    );

    // DM pairing / allowlist logic
    const storeAllowFrom =
      !isGroup &&
      dmPolicy !== "allowlist" &&
      (dmPolicy !== "open" || shouldComputeCommandAuthorized)
        ? await core.channel.pairing
            .readAllowFromStore({ channel: "qq", accountId })
            .catch(() => [])
        : [];
    const effectiveDmAllowFrom = [...configAllowFrom, ...storeAllowFrom];
    const dmAllowed = resolveQQAllowlistMatch({
      allowFrom: effectiveDmAllowFrom,
      senderId: ctx.senderOpenId,
    }).allowed;

    if (!isGroup && dmPolicy !== "open" && !dmAllowed) {
      if (dmPolicy === "pairing") {
        const { code, created } = await core.channel.pairing.upsertPairingRequest({
          channel: "qq",
          id: ctx.senderOpenId,
          accountId,
          meta: {},
        });
        if (created) {
          log(`qq[${accountId}]: pairing request sender=${ctx.senderOpenId}`);
          try {
            await sendQQMessage({
              cfg,
              to: `user:${ctx.senderOpenId}`,
              text: core.channel.pairing.buildPairingReply({
                channel: "qq",
                idLine: `Your QQ openid: ${ctx.senderOpenId}`,
                code,
              }),
              replyToMsgId: ctx.msgId,
              accountId,
            });
          } catch (err) {
            log(`qq[${accountId}]: pairing reply failed: ${String(err)}`);
          }
        }
      } else {
        log(
          `qq[${accountId}]: blocked unauthorized sender ${ctx.senderOpenId} (dmPolicy=${dmPolicy})`,
        );
      }
      return;
    }

    const commandAllowFrom = isGroup ? configAllowFrom : effectiveDmAllowFrom;
    const senderAllowedForCommands = resolveQQAllowlistMatch({
      allowFrom: commandAllowFrom,
      senderId: ctx.senderOpenId,
    }).allowed;
    const commandAuthorized = shouldComputeCommandAuthorized
      ? core.channel.commands.resolveCommandAuthorizedFromAuthorizers({
          useAccessGroups,
          authorizers: [
            { configured: commandAllowFrom.length > 0, allowed: senderAllowedForCommands },
          ],
        })
      : undefined;

    const qqFrom = `qq:${ctx.senderOpenId}`;
    const qqTo = isGroup ? `group:${ctx.groupOpenId}` : `user:${ctx.senderOpenId}`;
    const peerId = isGroup ? (ctx.groupOpenId ?? ctx.senderOpenId) : ctx.senderOpenId;

    const route = core.channel.routing.resolveAgentRoute({
      cfg,
      channel: "qq",
      accountId,
      peer: { kind: isGroup ? "group" : "direct", id: peerId },
    });

    const preview = ctx.content.replace(/\s+/g, " ").slice(0, 160);
    const inboundLabel = isGroup
      ? `QQ[${accountId}] message in group ${ctx.groupOpenId}`
      : `QQ[${accountId}] DM from ${ctx.senderOpenId}`;
    core.system.enqueueSystemEvent(`${inboundLabel}: ${preview}`, {
      sessionKey: route.sessionKey,
      contextKey: `qq:message:${peerId}:${ctx.msgId}`,
    });

    const envelopeOptions = core.channel.reply.resolveEnvelopeFormatOptions(cfg);
    const messageBody = `${ctx.senderOpenId}: ${ctx.content}`;
    const body = core.channel.reply.formatAgentEnvelope({
      channel: "QQ",
      from: isGroup ? `${ctx.groupOpenId}:${ctx.senderOpenId}` : ctx.senderOpenId,
      timestamp: new Date(ctx.timestamp),
      envelope: envelopeOptions,
      body: messageBody,
    });

    let combinedBody = body;
    const historyKey = isGroup ? ctx.groupOpenId : undefined;

    if (isGroup && historyKey && chatHistories) {
      combinedBody = buildPendingHistoryContextFromMap({
        historyMap: chatHistories,
        historyKey,
        limit: historyLimit,
        currentMessage: combinedBody,
        formatEntry: (entry) =>
          core.channel.reply.formatAgentEnvelope({
            channel: "QQ",
            from: `${ctx.groupOpenId}:${entry.sender}`,
            timestamp: entry.timestamp,
            body: entry.body,
            envelope: envelopeOptions,
          }),
      });
    }

    const ctxPayload = core.channel.reply.finalizeInboundContext({
      Body: combinedBody,
      BodyForAgent: ctx.content,
      RawBody: ctx.content,
      CommandBody: ctx.content,
      From: qqFrom,
      To: qqTo,
      SessionKey: route.sessionKey,
      AccountId: route.accountId,
      ChatType: isGroup ? "group" : "direct",
      GroupSubject: isGroup ? ctx.groupOpenId : undefined,
      SenderName: ctx.senderOpenId,
      SenderId: ctx.senderOpenId,
      Provider: "qq" as const,
      Surface: "qq" as const,
      MessageSid: ctx.msgId,
      Timestamp: Date.now(),
      WasMentioned: isGroup,
      CommandAuthorized: commandAuthorized,
      OriginatingChannel: "qq" as const,
      OriginatingTo: qqTo,
    });

    const textChunkLimit = core.channel.text.resolveTextChunkLimit(cfg, "qq", accountId, {
      fallbackLimit: 2000,
    });
    const chunkMode = core.channel.text.resolveChunkMode(cfg, "qq");
    const prefixContext = createReplyPrefixContext({ cfg, agentId: route.agentId });

    const { dispatcher, replyOptions, markDispatchIdle } =
      core.channel.reply.createReplyDispatcherWithTyping({
        responsePrefix: prefixContext.responsePrefix,
        responsePrefixContextProvider: prefixContext.responsePrefixContextProvider,
        deliver: async (payload) => {
          const text = payload.text ?? "";
          if (!text.trim()) return;
          for (const chunk of core.channel.text.chunkTextWithMode(
            text,
            textChunkLimit,
            chunkMode,
          )) {
            await sendQQMessage({
              cfg,
              to: qqTo,
              text: chunk,
              replyToMsgId: ctx.msgId,
              accountId,
            });
          }
        },
        onError: async (err) => {
          error(`qq[${accountId}] reply failed: ${String(err)}`);
        },
        onIdle: () => {},
      });

    log(`qq[${accountId}]: dispatching to agent (session=${route.sessionKey})`);

    const { queuedFinal, counts } = await core.channel.reply.dispatchReplyFromConfig({
      ctx: ctxPayload,
      cfg,
      dispatcher,
      replyOptions: {
        ...replyOptions,
        onModelSelected: prefixContext.onModelSelected,
      },
    });

    markDispatchIdle();

    if (isGroup && historyKey && chatHistories) {
      clearHistoryEntriesIfEnabled({ historyMap: chatHistories, historyKey, limit: historyLimit });
    }

    log(
      `qq[${accountId}]: dispatch complete (queuedFinal=${queuedFinal}, replies=${counts.final})`,
    );
  } catch (err) {
    error(`qq[${accountId}]: failed to dispatch message: ${String(err)}`);
  }
}
