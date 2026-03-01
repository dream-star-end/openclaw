import type { ClawdbotConfig } from "openclaw/plugin-sdk";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "openclaw/plugin-sdk/account-id";
import type { QQConfig, ResolvedQQAccount } from "./types.js";

export function resolveQQCredentials(cfg?: QQConfig): {
  appId: string;
  appSecret: string;
} | null {
  const appId = cfg?.appId?.trim() || process.env.QQ_BOT_APP_ID?.trim();
  const appSecret = cfg?.appSecret?.trim() || process.env.QQ_BOT_APP_SECRET?.trim();
  if (!appId || !appSecret) {
    return null;
  }
  return { appId, appSecret };
}

export function resolveQQAccount(params: {
  cfg: ClawdbotConfig;
  accountId?: string | null;
}): ResolvedQQAccount {
  const accountId = normalizeAccountId(params.accountId);
  const qqCfg = params.cfg.channels?.qq as QQConfig | undefined;
  const enabled = qqCfg?.enabled !== false;
  const creds = resolveQQCredentials(qqCfg);

  return {
    accountId,
    enabled,
    configured: Boolean(creds),
    appId: creds?.appId,
    appSecret: creds?.appSecret,
    config: qqCfg ?? ({} as QQConfig),
  };
}

export function listQQAccountIds(_cfg: ClawdbotConfig): string[] {
  return [DEFAULT_ACCOUNT_ID];
}

export function resolveDefaultQQAccountId(_cfg: ClawdbotConfig): string {
  return DEFAULT_ACCOUNT_ID;
}
