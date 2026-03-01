import type { ClawdbotConfig, RuntimeEnv, HistoryEntry } from "openclaw/plugin-sdk";
import { resolveQQAccount } from "./accounts.js";
import { getOrCreateClient } from "./api-client.js";
import { handleQQMessage, parseC2CEvent, parseGroupEvent } from "./bot.js";
import type {
  QQWSPayload,
  QQC2CMessageEvent,
  QQGroupMessageEvent,
  ResolvedQQAccount,
} from "./types.js";

export type MonitorQQOpts = {
  config?: ClawdbotConfig;
  runtime?: RuntimeEnv;
  abortSignal?: AbortSignal;
  accountId?: string;
};

// WebSocket opcodes
const OP_DISPATCH = 0;
const OP_HEARTBEAT = 1;
const OP_IDENTIFY = 2;
const OP_RESUME = 6;
const OP_RECONNECT = 7;
const OP_INVALID_SESSION = 9;
const OP_HELLO = 10;
const OP_HEARTBEAT_ACK = 11;

// Intents: C2C + group messages
const INTENT_GROUP_AND_C2C = 1 << 25;

const RECONNECT_BASE_MS = 2000;
const RECONNECT_MAX_MS = 60_000;

export async function monitorQQProvider(opts: MonitorQQOpts = {}): Promise<void> {
  const cfg = opts.config;
  if (!cfg) throw new Error("Config is required for QQ monitor");

  const accountId = opts.accountId ?? "default";
  const account = resolveQQAccount({ cfg, accountId });
  if (!account.enabled || !account.configured) {
    throw new Error(`QQ account "${accountId}" not configured or disabled`);
  }

  return monitorSingleAccount({
    cfg,
    account,
    runtime: opts.runtime,
    abortSignal: opts.abortSignal,
  });
}

type MonitorAccountParams = {
  cfg: ClawdbotConfig;
  account: ResolvedQQAccount;
  runtime?: RuntimeEnv;
  abortSignal?: AbortSignal;
};

async function monitorSingleAccount(params: MonitorAccountParams): Promise<void> {
  const { cfg, account, runtime, abortSignal } = params;
  const { accountId } = account;
  const log = runtime?.log ?? console.log;
  const error = runtime?.error ?? console.error;

  if (!account.appId || !account.appSecret) {
    throw new Error(`QQ account "${accountId}" missing credentials`);
  }

  const client = getOrCreateClient({
    appId: account.appId,
    appSecret: account.appSecret,
    sandbox: account.config?.sandbox,
  });

  const chatHistories = new Map<string, HistoryEntry[]>();
  let sessionId: string | null = null;
  let lastSeq: number | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatAckReceived = true;
  let reconnectAttempts = 0;

  async function connect(): Promise<void> {
    const gatewayUrl = await client.getGatewayUrl();
    log(`qq[${accountId}]: connecting to gateway ${gatewayUrl}`);

    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(gatewayUrl);

      const cleanup = () => {
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        try {
          ws.close();
        } catch {
          // ignore
        }
      };

      const handleAbort = () => {
        log(`qq[${accountId}]: abort signal received`);
        cleanup();
        resolve();
      };

      if (abortSignal?.aborted) {
        cleanup();
        resolve();
        return;
      }
      abortSignal?.addEventListener("abort", handleAbort, { once: true });

      ws.addEventListener("open", () => {
        log(`qq[${accountId}]: WebSocket connected`);
      });

      ws.addEventListener("message", (event) => {
        try {
          const payload = JSON.parse(String(event.data)) as QQWSPayload;
          if (payload.s != null) lastSeq = payload.s;

          switch (payload.op) {
            case OP_HELLO:
              onHello(ws, payload);
              break;
            case OP_DISPATCH:
              onDispatch(payload);
              break;
            case OP_HEARTBEAT_ACK:
              heartbeatAckReceived = true;
              break;
            case OP_RECONNECT:
              log(`qq[${accountId}]: server requested reconnect`);
              cleanup();
              scheduleReconnect();
              break;
            case OP_INVALID_SESSION:
              log(`qq[${accountId}]: invalid session, will re-identify`);
              sessionId = null;
              cleanup();
              scheduleReconnect();
              break;
          }
        } catch (err) {
          error(`qq[${accountId}]: failed to parse WS message: ${String(err)}`);
        }
      });

      ws.addEventListener("close", (event) => {
        log(`qq[${accountId}]: WebSocket closed (code=${event.code})`);
        cleanup();
        abortSignal?.removeEventListener("abort", handleAbort);
        if (!abortSignal?.aborted) {
          scheduleReconnect();
        } else {
          resolve();
        }
      });

      ws.addEventListener("error", (event) => {
        error(`qq[${accountId}]: WebSocket error: ${String(event)}`);
      });

      async function onHello(ws: WebSocket, payload: QQWSPayload) {
        const heartbeatInterval =
          (payload.d as { heartbeat_interval?: number } | undefined)?.heartbeat_interval ?? 45000;

        // Start heartbeat
        heartbeatTimer = setInterval(() => {
          if (!heartbeatAckReceived) {
            log(`qq[${accountId}]: missed heartbeat ACK, reconnecting`);
            cleanup();
            scheduleReconnect();
            return;
          }
          heartbeatAckReceived = false;
          wsSend(ws, { op: OP_HEARTBEAT, d: lastSeq });
        }, heartbeatInterval);

        if (sessionId && lastSeq != null) {
          // Resume existing session
          const token = await client.getAccessToken();
          wsSend(ws, {
            op: OP_RESUME,
            d: { token: `QQBot ${token}`, session_id: sessionId, seq: lastSeq },
          });
        } else {
          // Identify
          const token = await client.getAccessToken();
          wsSend(ws, {
            op: OP_IDENTIFY,
            d: {
              token: `QQBot ${token}`,
              intents: INTENT_GROUP_AND_C2C,
              shard: [0, 1],
            },
          });
        }
      }

      function onDispatch(payload: QQWSPayload) {
        const eventType = payload.t;
        const data = payload.d;

        if (eventType === "READY") {
          const ready = data as { session_id?: string } | undefined;
          sessionId = ready?.session_id ?? null;
          reconnectAttempts = 0;
          log(`qq[${accountId}]: READY (session=${sessionId})`);
          return;
        }

        if (eventType === "RESUMED") {
          reconnectAttempts = 0;
          log(`qq[${accountId}]: session resumed`);
          return;
        }

        if (eventType === "C2C_MESSAGE_CREATE") {
          const event = data as unknown as QQC2CMessageEvent;
          const ctx = parseC2CEvent(event);
          handleQQMessage({ cfg, ctx, runtime, chatHistories, accountId }).catch((err) => {
            error(`qq[${accountId}]: C2C message handling error: ${String(err)}`);
          });
          return;
        }

        if (eventType === "GROUP_AT_MESSAGE_CREATE") {
          const event = data as unknown as QQGroupMessageEvent;
          const ctx = parseGroupEvent(event);
          handleQQMessage({ cfg, ctx, runtime, chatHistories, accountId }).catch((err) => {
            error(`qq[${accountId}]: group message handling error: ${String(err)}`);
          });
          return;
        }
      }

      function scheduleReconnect() {
        if (abortSignal?.aborted) {
          resolve();
          return;
        }
        const delay = Math.min(
          RECONNECT_BASE_MS * Math.pow(2, reconnectAttempts),
          RECONNECT_MAX_MS,
        );
        reconnectAttempts += 1;
        log(`qq[${accountId}]: reconnecting in ${delay}ms (attempt ${reconnectAttempts})`);
        setTimeout(() => {
          if (abortSignal?.aborted) {
            resolve();
            return;
          }
          connect().catch((err) => {
            error(`qq[${accountId}]: reconnect failed: ${String(err)}`);
            scheduleReconnect();
          });
        }, delay);
      }
    });
  }

  return connect();
}

function wsSend(ws: WebSocket, data: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}
