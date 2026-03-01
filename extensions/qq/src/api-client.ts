const TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
const API_BASE = "https://api.sgroup.qq.com";
const SANDBOX_API_BASE = "https://sandbox.api.sgroup.qq.com";

// Refresh token 60s before expiry for smooth transitions
const TOKEN_REFRESH_MARGIN_MS = 60_000;

type TokenState = {
  accessToken: string;
  expiresAt: number;
};

export type QQApiClientOptions = {
  appId: string;
  appSecret: string;
  sandbox?: boolean;
};

export class QQApiClient {
  private readonly appId: string;
  private readonly appSecret: string;
  private readonly baseUrl: string;
  private tokenState: TokenState | null = null;
  private tokenRefreshPromise: Promise<string> | null = null;

  constructor(opts: QQApiClientOptions) {
    this.appId = opts.appId;
    this.appSecret = opts.appSecret;
    this.baseUrl = opts.sandbox ? SANDBOX_API_BASE : API_BASE;
  }

  async getAccessToken(): Promise<string> {
    if (this.tokenState && Date.now() < this.tokenState.expiresAt - TOKEN_REFRESH_MARGIN_MS) {
      return this.tokenState.accessToken;
    }
    // Coalesce concurrent refresh calls
    if (!this.tokenRefreshPromise) {
      this.tokenRefreshPromise = this.refreshToken().finally(() => {
        this.tokenRefreshPromise = null;
      });
    }
    return this.tokenRefreshPromise;
  }

  private async refreshToken(): Promise<string> {
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: this.appId, clientSecret: this.appSecret }),
    });
    if (!res.ok) {
      throw new Error(`QQ token request failed: ${res.status} ${res.statusText}`);
    }
    const data = (await res.json()) as { access_token: string; expires_in: string };
    if (!data.access_token) {
      throw new Error("QQ token response missing access_token");
    }
    const expiresInMs = parseInt(data.expires_in, 10) * 1000;
    this.tokenState = {
      accessToken: data.access_token,
      expiresAt: Date.now() + expiresInMs,
    };
    return data.access_token;
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.getAccessToken();
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Authorization: `QQBot ${token}`,
      "Content-Type": "application/json",
    };
    const res = await fetch(url, {
      method,
      headers,
      body: body != null ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`QQ API ${method} ${path} failed: ${res.status} ${text}`);
    }
    // Some endpoints return empty body on success
    const text = await res.text();
    if (!text) return {} as T;
    return JSON.parse(text) as T;
  }

  async get<T = unknown>(path: string): Promise<T> {
    return this.request<T>("GET", path);
  }

  async post<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  /** Get the WebSocket gateway URL */
  async getGatewayUrl(): Promise<string> {
    const data = await this.get<{ url: string }>("/gateway");
    if (!data.url) {
      throw new Error("QQ gateway response missing url");
    }
    return data.url;
  }

  /** Send a text message to a C2C user (private chat) */
  async sendC2CMessage(
    openid: string,
    params: { content: string; msgId?: string; msgSeq?: number },
  ): Promise<{ id?: string }> {
    return this.post(`/v2/users/${openid}/messages`, {
      msg_type: 0,
      content: params.content,
      msg_id: params.msgId,
      msg_seq: params.msgSeq ?? 1,
    });
  }

  /** Send a text message to a group */
  async sendGroupMessage(
    groupOpenId: string,
    params: { content: string; msgId?: string; msgSeq?: number },
  ): Promise<{ id?: string }> {
    return this.post(`/v2/groups/${groupOpenId}/messages`, {
      msg_type: 0,
      content: params.content,
      msg_id: params.msgId,
      msg_seq: params.msgSeq ?? 1,
    });
  }
}

/** Shared client cache keyed by appId */
const clientCache = new Map<string, QQApiClient>();

export function getOrCreateClient(opts: QQApiClientOptions): QQApiClient {
  const key = `${opts.appId}:${opts.sandbox ? "sandbox" : "prod"}`;
  let client = clientCache.get(key);
  if (!client) {
    client = new QQApiClient(opts);
    clientCache.set(key, client);
  }
  return client;
}
