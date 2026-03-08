import type { OpenClawConfig } from "../config/config.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import type { AgentEventPayload } from "./agent-events.js";
import { onAgentEvent } from "./agent-events.js";
import type { HeartbeatEventPayload } from "./heartbeat-events.js";
import { onHeartbeatEvent } from "./heartbeat-events.js";
import { deliverOutboundPayloads } from "./outbound/deliver.js";

const log = createSubsystemLogger("activity-monitor");

export type ActivityMonitorConfig = {
  enabled?: boolean;
  channel?: string;
  to?: string;
  accountId?: string;
  throttleSeconds?: number;
  /** Event streams to forward (default: all key events). */
  events?: string[];
};

type BufferedEvent = {
  ts: number;
  agentId: string;
  summary: string;
};

let unsubs: (() => void)[] = [];

/**
 * Start the activity monitor. Subscribes to agent and heartbeat events,
 * batches them, and forwards compact summaries to a configured channel.
 * Fully opt-in: no-op unless config.agents.defaults.activityMonitor.enabled is true.
 */
export function startActivityMonitor(opts: { cfg: OpenClawConfig }): () => void {
  const monitorCfg = resolveMonitorConfig(opts.cfg);
  if (!monitorCfg?.enabled || !monitorCfg.channel || !monitorCfg.to) {
    return () => {};
  }

  const throttleMs = (monitorCfg.throttleSeconds ?? 30) * 1000;
  const allowedStreams = new Set(monitorCfg.events ?? ["lifecycle", "tool", "error"]);
  const buffer: BufferedEvent[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const flush = async () => {
    if (stopped || buffer.length === 0) {
      return;
    }
    const batch = buffer.splice(0);
    const text = formatBatch(batch);
    try {
      await deliverOutboundPayloads({
        cfg: opts.cfg,
        channel: monitorCfg.channel as Exclude<string, "none">,
        to: monitorCfg.to!,
        accountId: monitorCfg.accountId,
        payloads: [{ text }],
        bestEffort: true,
        silent: true,
      });
    } catch (err) {
      log.warn(`delivery failed: ${String(err)}`);
    }
  };

  const scheduleFlush = () => {
    if (flushTimer || stopped) {
      return;
    }
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, throttleMs);
  };

  const agentUnsub = onAgentEvent((evt: AgentEventPayload) => {
    if (!allowedStreams.has(evt.stream)) {
      return;
    }
    const agentId = extractAgentId(evt.sessionKey);
    const summary = summarizeAgentEvent(evt);
    if (!summary) {
      return;
    }
    buffer.push({ ts: evt.ts, agentId, summary });
    scheduleFlush();
  });

  const heartbeatUnsub = onHeartbeatEvent((evt: HeartbeatEventPayload) => {
    const summary = summarizeHeartbeatEvent(evt);
    if (!summary) {
      return;
    }
    buffer.push({ ts: evt.ts, agentId: "heartbeat", summary });
    scheduleFlush();
  });

  unsubs = [agentUnsub, heartbeatUnsub];

  log.info(
    `started → ${monitorCfg.channel}:${monitorCfg.to} (throttle ${monitorCfg.throttleSeconds ?? 30}s)`,
  );

  return () => {
    stopped = true;
    if (flushTimer) {
      clearTimeout(flushTimer);
    }
    for (const unsub of unsubs) {
      unsub();
    }
    unsubs = [];
  };
}

function resolveMonitorConfig(cfg: OpenClawConfig): ActivityMonitorConfig | undefined {
  const defaults = cfg.agents?.defaults as Record<string, unknown> | undefined;
  if (!defaults) {
    return undefined;
  }
  return defaults.activityMonitor as ActivityMonitorConfig | undefined;
}

function extractAgentId(sessionKey?: string): string {
  if (!sessionKey) {
    return "system";
  }
  const parts = sessionKey.split(":");
  // sessionKey formats: "telegram:claude:dm:123", "feishu:chatgpt:group:abc", "cron:main:..."
  return parts.length >= 2 ? parts[1] : parts[0];
}

function summarizeAgentEvent(evt: AgentEventPayload): string | null {
  const data = evt.data;
  switch (evt.stream) {
    case "lifecycle": {
      const phase = data.phase ?? data.event ?? data.type;
      if (phase === "start" || phase === "run-start") {
        return "▶ 开始运行";
      }
      if (phase === "end" || phase === "run-end" || phase === "run-complete") {
        return "✅ 运行结束";
      }
      if (phase === "error") {
        const err = data.error;
        const msg = typeof err === "string" ? err.slice(0, 80) : "执行出错";
        return `❌ ${msg}`;
      }
      if (phase === "compaction") {
        return "📦 上下文压缩";
      }
      if (phase === "memory-flush") {
        return "💾 记忆刷写";
      }
      if (typeof phase === "string") {
        return `⚙ ${phase}`;
      }
      return null;
    }
    case "tool": {
      const tool = data.tool ?? data.name ?? data.toolName;
      const phase = data.phase ?? data.status ?? data.event;
      if (phase === "start" || phase === "call") {
        return `🔧 ${typeof tool === "string" ? tool : "tool"}`;
      }
      if (phase === "result" || phase === "end") {
        return null;
      }
      if (typeof tool === "string") {
        return `🔧 ${tool}`;
      }
      return null;
    }
    case "error": {
      const msg = data.message ?? data.error ?? data.reason;
      const shortMsg = typeof msg === "string" ? msg.slice(0, 100) : "unknown error";
      return `❌ ${shortMsg}`;
    }
    default:
      return null;
  }
}

function summarizeHeartbeatEvent(evt: HeartbeatEventPayload): string | null {
  switch (evt.status) {
    case "sent":
      return `💓 心跳: ${evt.preview?.slice(0, 60) ?? "已发送"}`;
    case "failed":
      return `❌ 心跳失败: ${evt.reason ?? "unknown"}`;
    case "ok-empty":
    case "ok-token":
    case "skipped":
      return null;
  }
}

function formatBatch(events: BufferedEvent[]): string {
  const grouped = new Map<string, string[]>();
  for (const evt of events) {
    const list = grouped.get(evt.agentId) ?? [];
    list.push(evt.summary);
    grouped.set(evt.agentId, list);
  }
  const lines: string[] = [];
  const now = new Date();
  lines.push(`📊 Agent 活动 ${now.toLocaleTimeString("zh-CN", { hour12: false })}`);
  for (const [agentId, summaries] of grouped) {
    lines.push(`[${agentId}] ${summaries.join(" → ")}`);
  }
  return lines.join("\n");
}
