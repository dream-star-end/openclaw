import { QQApiClient, type QQApiClientOptions } from "./api-client.js";
import type { QQProbeResult } from "./types.js";

/**
 * Probe the QQ Bot connection by attempting to acquire an access token
 * and calling the gateway endpoint.
 */
export async function probeQQ(creds?: Partial<QQApiClientOptions>): Promise<QQProbeResult> {
  if (!creds?.appId || !creds?.appSecret) {
    return { ok: false, error: "missing credentials (appId, appSecret)" };
  }

  try {
    const client = new QQApiClient({
      appId: creds.appId,
      appSecret: creds.appSecret,
      sandbox: creds.sandbox,
    });
    // Verify credentials by fetching a token and calling the gateway endpoint
    const gatewayUrl = await client.getGatewayUrl();
    if (!gatewayUrl) {
      return { ok: false, appId: creds.appId, error: "gateway returned empty URL" };
    }
    return { ok: true, appId: creds.appId };
  } catch (err) {
    return {
      ok: false,
      appId: creds.appId,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
