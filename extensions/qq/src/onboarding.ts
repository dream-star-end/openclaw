import type {
  ChannelOnboardingAdapter,
  ChannelOnboardingDmPolicy,
  ClawdbotConfig,
  DmPolicy,
  WizardPrompter,
} from "openclaw/plugin-sdk";
import { addWildcardAllowFrom, DEFAULT_ACCOUNT_ID, formatDocsLink } from "openclaw/plugin-sdk";
import { resolveQQCredentials } from "./accounts.js";
import { probeQQ } from "./probe.js";
import type { QQConfig } from "./types.js";

const channel = "qq" as const;

function setQQDmPolicy(cfg: ClawdbotConfig, dmPolicy: DmPolicy): ClawdbotConfig {
  const allowFrom =
    dmPolicy === "open"
      ? addWildcardAllowFrom(cfg.channels?.qq?.allowFrom)?.map((entry) => String(entry))
      : undefined;
  return {
    ...cfg,
    channels: {
      ...cfg.channels,
      qq: {
        ...cfg.channels?.qq,
        dmPolicy,
        ...(allowFrom ? { allowFrom } : {}),
      },
    },
  };
}

function setQQAllowFrom(cfg: ClawdbotConfig, allowFrom: string[]): ClawdbotConfig {
  return {
    ...cfg,
    channels: {
      ...cfg.channels,
      qq: { ...cfg.channels?.qq, allowFrom },
    },
  };
}

function parseAllowFromInput(raw: string): string[] {
  return raw
    .split(/[\n,;]+/g)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

async function promptQQAllowFrom(params: {
  cfg: ClawdbotConfig;
  prompter: WizardPrompter;
}): Promise<ClawdbotConfig> {
  const existing = params.cfg.channels?.qq?.allowFrom ?? [];
  await params.prompter.note(
    [
      "Allowlist QQ DMs by user openid.",
      "You can find user openid from QQ Bot management console.",
      "Example: 48A7F04992C1486D8A504E59C1FF2918",
    ].join("\n"),
    "QQ allowlist",
  );

  while (true) {
    const entry = await params.prompter.text({
      message: "QQ allowFrom (user openids)",
      placeholder: "openid1, openid2",
      initialValue: existing[0] ? String(existing[0]) : undefined,
      validate: (value) => (String(value ?? "").trim() ? undefined : "Required"),
    });
    const parts = parseAllowFromInput(String(entry));
    if (parts.length === 0) {
      await params.prompter.note("Enter at least one user.", "QQ allowlist");
      continue;
    }
    const unique = [
      ...new Set([
        ...existing.map((v: string | number) => String(v).trim()).filter(Boolean),
        ...parts,
      ]),
    ];
    return setQQAllowFrom(params.cfg, unique);
  }
}

async function noteQQCredentialHelp(prompter: WizardPrompter): Promise<void> {
  await prompter.note(
    [
      "1) Go to QQ Bot platform (q.qq.com)",
      "2) Create a bot application",
      "3) Get AppID and AppSecret from the app settings",
      "4) Enable required intents (GROUP_AND_C2C_EVENT)",
      "5) Tip: you can also set QQ_BOT_APP_ID / QQ_BOT_APP_SECRET env vars.",
      `Docs: ${formatDocsLink("/channels/qq", "qq")}`,
    ].join("\n"),
    "QQ Bot credentials",
  );
}

async function promptQQCredentials(prompter: WizardPrompter): Promise<{
  appId: string;
  appSecret: string;
}> {
  const appId = String(
    await prompter.text({
      message: "Enter QQ Bot AppID",
      validate: (value) => (value?.trim() ? undefined : "Required"),
    }),
  ).trim();
  const appSecret = String(
    await prompter.text({
      message: "Enter QQ Bot AppSecret",
      validate: (value) => (value?.trim() ? undefined : "Required"),
    }),
  ).trim();
  return { appId, appSecret };
}

function setQQGroupPolicy(
  cfg: ClawdbotConfig,
  groupPolicy: "open" | "allowlist" | "disabled",
): ClawdbotConfig {
  return {
    ...cfg,
    channels: {
      ...cfg.channels,
      qq: { ...cfg.channels?.qq, enabled: true, groupPolicy },
    },
  };
}

function setQQGroupAllowFrom(cfg: ClawdbotConfig, groupAllowFrom: string[]): ClawdbotConfig {
  return {
    ...cfg,
    channels: {
      ...cfg.channels,
      qq: { ...cfg.channels?.qq, groupAllowFrom },
    },
  };
}

const dmPolicy: ChannelOnboardingDmPolicy = {
  label: "QQ",
  channel,
  policyKey: "channels.qq.dmPolicy",
  allowFromKey: "channels.qq.allowFrom",
  getCurrent: (cfg) => (cfg.channels?.qq as QQConfig | undefined)?.dmPolicy ?? "pairing",
  setPolicy: (cfg, policy) => setQQDmPolicy(cfg, policy),
  promptAllowFrom: promptQQAllowFrom,
};

export const qqOnboardingAdapter: ChannelOnboardingAdapter = {
  channel,
  getStatus: async ({ cfg }) => {
    const qqCfg = cfg.channels?.qq as QQConfig | undefined;
    const configured = Boolean(resolveQQCredentials(qqCfg));

    let probeResult = null;
    if (configured && qqCfg) {
      try {
        probeResult = await probeQQ({
          appId: qqCfg.appId,
          appSecret: qqCfg.appSecret,
          sandbox: qqCfg.sandbox,
        });
      } catch {
        // Ignore probe errors
      }
    }

    const statusLines: string[] = [];
    if (!configured) {
      statusLines.push("QQ: needs bot credentials");
    } else if (probeResult?.ok) {
      statusLines.push("QQ: connected");
    } else {
      statusLines.push("QQ: configured (connection not verified)");
    }

    return {
      channel,
      configured,
      statusLines,
      selectionHint: configured ? "configured" : "needs bot creds",
      quickstartScore: configured ? 2 : 0,
    };
  },

  configure: async ({ cfg, prompter }) => {
    const qqCfg = cfg.channels?.qq as QQConfig | undefined;
    const resolved = resolveQQCredentials(qqCfg);
    const hasConfigCreds = Boolean(qqCfg?.appId?.trim() && qqCfg?.appSecret?.trim());
    const canUseEnv = Boolean(
      !hasConfigCreds && process.env.QQ_BOT_APP_ID?.trim() && process.env.QQ_BOT_APP_SECRET?.trim(),
    );

    let next = cfg;
    let appId: string | null = null;
    let appSecret: string | null = null;

    if (!resolved) {
      await noteQQCredentialHelp(prompter);
    }

    if (canUseEnv) {
      const keepEnv = await prompter.confirm({
        message: "QQ_BOT_APP_ID + QQ_BOT_APP_SECRET detected. Use env vars?",
        initialValue: true,
      });
      if (keepEnv) {
        next = {
          ...next,
          channels: { ...next.channels, qq: { ...next.channels?.qq, enabled: true } },
        };
      } else {
        const entered = await promptQQCredentials(prompter);
        appId = entered.appId;
        appSecret = entered.appSecret;
      }
    } else if (hasConfigCreds) {
      const keep = await prompter.confirm({
        message: "QQ credentials already configured. Keep them?",
        initialValue: true,
      });
      if (!keep) {
        const entered = await promptQQCredentials(prompter);
        appId = entered.appId;
        appSecret = entered.appSecret;
      }
    } else {
      const entered = await promptQQCredentials(prompter);
      appId = entered.appId;
      appSecret = entered.appSecret;
    }

    if (appId && appSecret) {
      next = {
        ...next,
        channels: {
          ...next.channels,
          qq: { ...next.channels?.qq, enabled: true, appId, appSecret },
        },
      };

      // Test connection
      try {
        const probe = await probeQQ({ appId, appSecret, sandbox: qqCfg?.sandbox });
        if (probe.ok) {
          await prompter.note("Connected to QQ Bot API", "QQ connection test");
        } else {
          await prompter.note(
            `Connection failed: ${probe.error ?? "unknown error"}`,
            "QQ connection test",
          );
        }
      } catch (err) {
        await prompter.note(`Connection test failed: ${String(err)}`, "QQ connection test");
      }
    }

    // Sandbox toggle
    const useSandbox = await prompter.confirm({
      message: "Use sandbox environment? (for development/testing)",
      initialValue: qqCfg?.sandbox ?? false,
    });
    next = {
      ...next,
      channels: { ...next.channels, qq: { ...next.channels?.qq, sandbox: useSandbox } },
    };

    // Group policy
    const groupPolicy = await prompter.select({
      message: "Group chat policy",
      options: [
        { value: "allowlist", label: "Allowlist - only respond in specific groups" },
        { value: "open", label: "Open - respond in all groups (requires @mention)" },
        { value: "disabled", label: "Disabled - don't respond in groups" },
      ],
      initialValue: qqCfg?.groupPolicy ?? "allowlist",
    });
    if (groupPolicy) {
      next = setQQGroupPolicy(next, groupPolicy as "open" | "allowlist" | "disabled");
    }

    // Group allowlist if needed
    if (groupPolicy === "allowlist") {
      const existing = qqCfg?.groupAllowFrom ?? [];
      const entry = await prompter.text({
        message: "Group chat allowlist (group openids)",
        placeholder: "group_openid1, group_openid2",
        initialValue: existing.length > 0 ? existing.map(String).join(", ") : undefined,
      });
      if (entry) {
        const parts = parseAllowFromInput(String(entry));
        if (parts.length > 0) {
          next = setQQGroupAllowFrom(next, parts);
        }
      }
    }

    return { cfg: next, accountId: DEFAULT_ACCOUNT_ID };
  },

  dmPolicy,

  disable: (cfg) => ({
    ...cfg,
    channels: { ...cfg.channels, qq: { ...cfg.channels?.qq, enabled: false } },
  }),
};
