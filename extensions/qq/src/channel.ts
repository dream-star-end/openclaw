import type { ChannelMeta, ChannelPlugin, ClawdbotConfig } from "openclaw/plugin-sdk";
import {
  buildBaseChannelStatusSummary,
  createDefaultChannelRuntimeState,
  DEFAULT_ACCOUNT_ID,
  PAIRING_APPROVED_MESSAGE,
  resolveAllowlistProviderRuntimeGroupPolicy,
  resolveDefaultGroupPolicy,
} from "openclaw/plugin-sdk";
import {
  resolveQQAccount,
  resolveQQCredentials,
  listQQAccountIds,
  resolveDefaultQQAccountId,
} from "./accounts.js";
import { qqOnboardingAdapter } from "./onboarding.js";
import { qqOutbound } from "./outbound.js";
import { probeQQ } from "./probe.js";
import { sendQQMessage } from "./send.js";
import { normalizeQQTarget, looksLikeQQId } from "./targets.js";
import type { QQConfig, ResolvedQQAccount } from "./types.js";

const meta: ChannelMeta = {
  id: "qq",
  label: "QQ",
  selectionLabel: "QQ Bot (QQ机器人)",
  docsPath: "/channels/qq",
  docsLabel: "qq",
  blurb: "QQ official bot with C2C and group messaging.",
  aliases: [],
  order: 71,
};

export const qqPlugin: ChannelPlugin<ResolvedQQAccount> = {
  id: "qq",
  meta: { ...meta },
  pairing: {
    idLabel: "qqOpenId",
    normalizeAllowEntry: (entry) => entry.replace(/^qq:/i, ""),
    notifyApproval: async ({ cfg, id }) => {
      await sendQQMessage({
        cfg,
        to: `user:${id}`,
        text: PAIRING_APPROVED_MESSAGE,
      });
    },
  },
  capabilities: {
    chatTypes: ["direct", "channel"],
    polls: false,
    threads: false,
    media: false,
    reactions: false,
    edit: false,
    reply: true,
  },
  agentPrompt: {
    messageToolHints: () => [
      "- QQ targeting: omit `target` to reply to the current conversation (auto-inferred). Explicit targets: `user:<openid>` or `group:<group_openid>`.",
      "- QQ passive replies (with msg_id) are preferred; active messages are rate-limited (4/month per user or group).",
    ],
  },
  groups: {},
  reload: { configPrefixes: ["channels.qq"] },
  configSchema: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean" },
        appId: { type: "string" },
        appSecret: { type: "string" },
        sandbox: { type: "boolean" },
        dmPolicy: { type: "string", enum: ["open", "pairing", "allowlist"] },
        allowFrom: { type: "array", items: { oneOf: [{ type: "string" }, { type: "number" }] } },
        groupPolicy: { type: "string", enum: ["open", "allowlist", "disabled"] },
        groupAllowFrom: {
          type: "array",
          items: { oneOf: [{ type: "string" }, { type: "number" }] },
        },
        historyLimit: { type: "integer", minimum: 0 },
        textChunkLimit: { type: "integer", minimum: 1 },
        chunkMode: { type: "string", enum: ["length", "newline"] },
      },
    },
  },
  config: {
    listAccountIds: (cfg) => listQQAccountIds(cfg),
    resolveAccount: (cfg, accountId) => resolveQQAccount({ cfg, accountId }),
    defaultAccountId: (cfg) => resolveDefaultQQAccountId(cfg),
    setAccountEnabled: ({ cfg, enabled }) => ({
      ...cfg,
      channels: { ...cfg.channels, qq: { ...cfg.channels?.qq, enabled } },
    }),
    deleteAccount: ({ cfg }) => {
      const next = { ...cfg } as ClawdbotConfig;
      const nextChannels = { ...cfg.channels };
      delete (nextChannels as Record<string, unknown>).qq;
      if (Object.keys(nextChannels).length > 0) {
        next.channels = nextChannels;
      } else {
        delete next.channels;
      }
      return next;
    },
    isConfigured: (account) => account.configured,
    describeAccount: (account) => ({
      accountId: account.accountId,
      enabled: account.enabled,
      configured: account.configured,
      appId: account.appId,
    }),
    resolveAllowFrom: ({ cfg }) => {
      const qqCfg = cfg.channels?.qq as QQConfig | undefined;
      return (qqCfg?.allowFrom ?? []).map((entry) => String(entry));
    },
    formatAllowFrom: ({ allowFrom }) =>
      allowFrom
        .map((entry) => String(entry).trim())
        .filter(Boolean)
        .map((entry) => entry.toLowerCase()),
  },
  security: {
    collectWarnings: ({ cfg }) => {
      const qqCfg = cfg.channels?.qq as QQConfig | undefined;
      const defaultGroupPolicy = resolveDefaultGroupPolicy(cfg);
      const { groupPolicy } = resolveAllowlistProviderRuntimeGroupPolicy({
        providerConfigPresent: cfg.channels?.qq !== undefined,
        groupPolicy: qqCfg?.groupPolicy,
        defaultGroupPolicy,
      });
      if (groupPolicy !== "open") return [];
      return [
        `- QQ groups: groupPolicy="open" allows any group member to trigger (mention-gated). Set channels.qq.groupPolicy="allowlist" + channels.qq.groupAllowFrom to restrict.`,
      ];
    },
  },
  setup: {
    resolveAccountId: () => DEFAULT_ACCOUNT_ID,
    applyAccountConfig: ({ cfg }) => ({
      ...cfg,
      channels: { ...cfg.channels, qq: { ...cfg.channels?.qq, enabled: true } },
    }),
  },
  onboarding: qqOnboardingAdapter,
  messaging: {
    normalizeTarget: (raw) => normalizeQQTarget(raw) ?? undefined,
    targetResolver: {
      looksLikeId: looksLikeQQId,
      hint: "<user:openid|group:group_openid>",
    },
  },
  directory: {
    self: async () => null,
    listPeers: async () => [],
    listGroups: async () => [],
  },
  outbound: qqOutbound,
  status: {
    defaultRuntime: createDefaultChannelRuntimeState(DEFAULT_ACCOUNT_ID, {}),
    buildChannelSummary: ({ snapshot }) => ({
      ...buildBaseChannelStatusSummary(snapshot),
      probe: snapshot.probe,
      lastProbeAt: snapshot.lastProbeAt ?? null,
    }),
    probeAccount: async ({ account }) => {
      return await probeQQ({
        appId: account.appId,
        appSecret: account.appSecret,
        sandbox: account.config?.sandbox,
      });
    },
    buildAccountSnapshot: ({ account, runtime, probe }) => ({
      accountId: account.accountId,
      enabled: account.enabled,
      configured: account.configured,
      appId: account.appId,
      running: runtime?.running ?? false,
      lastStartAt: runtime?.lastStartAt ?? null,
      lastStopAt: runtime?.lastStopAt ?? null,
      lastError: runtime?.lastError ?? null,
      probe,
    }),
  },
  gateway: {
    startAccount: async (ctx) => {
      const { monitorQQProvider } = await import("./monitor.js");
      const account = resolveQQAccount({ cfg: ctx.cfg, accountId: ctx.accountId });
      ctx.setStatus({ accountId: ctx.accountId });
      ctx.log?.info(`starting qq[${ctx.accountId}]`);
      return monitorQQProvider({
        config: ctx.cfg,
        runtime: ctx.runtime,
        abortSignal: ctx.abortSignal,
        accountId: ctx.accountId,
      });
    },
  },
};
