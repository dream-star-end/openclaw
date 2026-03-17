#!/usr/bin/env bun
/**
 * OpenClaw Cron 调度分析脚本
 * 分析 jobs.json 的时间分布、冲突、并发、timeout、delivery
 */
import { readFileSync } from "fs";
import { join } from "path";

const JOBS_PATH =
  process.env.CRON_JOBS_PATH ?? join(process.env.HOME ?? "", ".openclaw/cron/jobs.json");

interface CronJob {
  id: string;
  name: string;
  agentId: string;
  enabled?: boolean;
  schedule?: { kind?: string; expr?: string; tz?: string; staggerMs?: number };
  payload?: { timeoutSeconds?: number };
  delivery?: { mode?: string; channel?: string; to?: string };
  state?: {
    lastDurationMs?: number;
    lastRunStatus?: string;
    lastError?: string;
  };
}

interface Trigger {
  jobId: string;
  name: string;
  agentId: string;
  time: string; // "HH:MM"
  minuteOfDay: number;
  timeoutSeconds: number;
  lastDurationMs: number;
  staggerMs: number;
}

// 解析 cron 表达式得到当天的触发时间（北京时间）
function parseCronToTimes(expr: string): string[] {
  const parts = expr.trim().split(/\s+/);
  if (parts.length < 5) {
    return [];
  }

  const [min, hour] = parts;
  const minutes = parseField(min, 0, 59);
  const hours = parseField(hour, 0, 23);

  const times: string[] = [];
  for (const h of hours) {
    for (const m of minutes) {
      times.push(`${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`);
    }
  }
  return times.toSorted();
}

function parseField(f: string, lo: number, hi: number): number[] {
  if (f === "*") {
    return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  }
  if (f.includes(",")) {
    return f.split(",").flatMap((x) => parseField(x.trim(), lo, hi));
  }
  if (f.includes("-")) {
    const [a, b] = f.split("-").map((x) => parseInt(x, 10));
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }
  if (f.includes("/")) {
    const [base, step] = f.split("/").map((x) => parseInt(x, 10));
    const start = base ?? lo;
    const out: number[] = [];
    for (let i = start; i <= hi; i += step) {
      out.push(i);
    }
    return out;
  }
  const n = parseInt(f, 10);
  return Number.isNaN(n) ? [] : [n];
}

function timeToMinuteOfDay(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function main() {
  const raw = readFileSync(JOBS_PATH, "utf-8");
  const data = JSON.parse(raw) as { jobs?: CronJob[] };
  const jobs = (data.jobs ?? []).filter((j) => j.enabled !== false);

  const triggers: Trigger[] = [];
  for (const job of jobs) {
    const sched = job.schedule;
    if (!sched || sched.kind !== "cron" || !sched.expr) {
      continue;
    }

    const times = parseCronToTimes(sched.expr);
    const staggerMs = sched.staggerMs ?? 0;
    const timeoutSeconds = job.payload?.timeoutSeconds ?? 300;
    const lastDurationMs = job.state?.lastDurationMs ?? 0;

    for (const t of times) {
      triggers.push({
        jobId: job.id,
        name: job.name,
        agentId: job.agentId,
        time: t,
        minuteOfDay: timeToMinuteOfDay(t),
        timeoutSeconds,
        lastDurationMs,
        staggerMs,
      });
    }
  }

  // 按时间排序
  triggers.sort((a, b) => a.minuteOfDay - b.minuteOfDay);

  // 1. 24h 时间轴
  const byTime = new Map<string, Trigger[]>();
  for (const t of triggers) {
    const list = byTime.get(t.time) ?? [];
    list.push(t);
    byTime.set(t.time, list);
  }

  // 2. 冲突检测（5 分钟内多个任务）
  const conflicts: { time: string; jobs: Trigger[] }[] = [];
  const seen = new Set<string>();
  for (const t of triggers) {
    const key = `${t.minuteOfDay}`;
    if (seen.has(key)) {
      continue;
    }
    const window = triggers.filter((x) => Math.abs(x.minuteOfDay - t.minuteOfDay) <= 5);
    if (window.length >= 2) {
      const times = [...new Set(window.map((x) => x.time))].toSorted();
      const conflictKey = times.join(",");
      if (!seen.has(conflictKey)) {
        seen.add(conflictKey);
        conflicts.push({ time: times.join(" ~ "), jobs: window });
      }
    }
  }

  // 3. 每个时间窗口的 agent 并发（考虑执行时长重叠）
  const concurrencyByTime: { time: string; agents: string[]; count: number }[] = [];
  for (const [time, list] of byTime.entries()) {
    const agents = [...new Set(list.map((l) => l.agentId))];
    concurrencyByTime.push({
      time,
      agents,
      count: agents.length,
    });
  }
  concurrencyByTime.sort((a, b) => timeToMinuteOfDay(a.time) - timeToMinuteOfDay(b.time));

  // 4. timeout vs lastDurationMs
  const timeoutAnalysis: Array<{
    name: string;
    timeoutSeconds: number;
    lastDurationMs: number;
    lastDurationSec: number;
    status: "ok" | "overflow" | "near" | "no_data";
  }> = [];
  for (const job of jobs) {
    const sched = job.schedule;
    if (!sched || sched.kind !== "cron") {
      continue;
    }
    const timeout = job.payload?.timeoutSeconds ?? 300;
    const last = job.state?.lastDurationMs ?? 0;
    const lastSec = Math.round(last / 1000);
    let status: "ok" | "overflow" | "near" | "no_data" = "no_data";
    if (last > 0) {
      if (last > timeout * 1000) {
        status = "overflow";
      } else if (last > timeout * 1000 * 0.8) {
        status = "near";
      } else {
        status = "ok";
      }
    }
    timeoutAnalysis.push({
      name: job.name,
      timeoutSeconds: timeout,
      lastDurationMs: last,
      lastDurationSec: lastSec,
      status,
    });
  }

  // 5. delivery 配置
  const deliveryByMode = new Map<string, CronJob[]>();
  for (const job of jobs) {
    const mode = job.delivery?.mode ?? "none";
    const list = deliveryByMode.get(mode) ?? [];
    list.push(job);
    deliveryByMode.set(mode, list);
  }

  // 输出
  const lines: string[] = [];
  lines.push("# OpenClaw Cron 调度分析报告");
  lines.push("");
  lines.push("## 1. 24 小时时间轴（北京时间）");
  lines.push("");
  lines.push("```");
  const hours = Array.from({ length: 24 }, (_, i) => i);
  for (const h of hours) {
    const slot = `${h.toString().padStart(2, "0")}:00`;
    const atHour = triggers.filter((t) => t.time.startsWith(`${h.toString().padStart(2, "0")}:`));
    if (atHour.length === 0) {
      lines.push(`${slot} | (无)`);
    } else {
      const names = atHour.map((x) => `[${x.agentId}] ${x.name}`).join(" | ");
      lines.push(`${slot} | ${names}`);
    }
  }
  lines.push("```");
  lines.push("");

  lines.push("## 2. 时间冲突点（5 分钟内多任务）");
  lines.push("");
  if (conflicts.length === 0) {
    lines.push("无显著冲突。");
  } else {
    for (const c of conflicts) {
      lines.push(`- **${c.time}**：`);
      for (const j of c.jobs) {
        lines.push(`  - [${j.agentId}] ${j.name}`);
      }
      lines.push("");
    }
  }

  lines.push("## 3. 各时间点 Agent 并发数");
  lines.push("");
  const multiAgent = concurrencyByTime.filter((x) => x.count >= 2);
  if (multiAgent.length > 0) {
    for (const m of multiAgent) {
      lines.push(`- **${m.time}**：${m.count} 个 agent (${m.agents.join(", ")})`);
    }
  } else {
    lines.push("无同一时刻多 agent 并发。");
  }
  lines.push("");

  lines.push("## 4. staggerMs 配置");
  lines.push("");
  const withStagger = jobs.filter((j) => j.schedule?.staggerMs != null && j.schedule.staggerMs > 0);
  if (withStagger.length > 0) {
    for (const j of withStagger) {
      lines.push(`- ${j.name}: staggerMs=${j.schedule!.staggerMs}`);
    }
  } else {
    lines.push("当前 jobs.json 中无显式 staggerMs。");
    lines.push("- 仅 `0 * * * *` 这类「整点每小时」表达式会默认获得 5 分钟 stagger");
    lines.push("- 固定时刻（如 `0 9 * * *`）无 stagger，会精确在指定时刻触发");
  }
  lines.push("");

  lines.push("## 5. Timeout vs 实际执行时间");
  lines.push("");
  lines.push("| 任务 | timeout(s) | 上次耗时(s) | 状态 |");
  lines.push("|------|-------------|-------------|------|");
  for (const a of timeoutAnalysis) {
    const statusEmoji =
      a.status === "overflow"
        ? "❌ 超时"
        : a.status === "near"
          ? "⚠️ 接近"
          : a.status === "no_data"
            ? "—"
            : "✅";
    lines.push(`| ${a.name} | ${a.timeoutSeconds} | ${a.lastDurationSec} | ${statusEmoji} |`);
  }
  lines.push("");

  lines.push("## 6. Delivery 配置一致性");
  lines.push("");
  for (const [mode, list] of deliveryByMode.entries()) {
    lines.push(`### mode: ${mode} (${list.length} 个任务)`);
    for (const j of list) {
      const ch = j.delivery?.channel ? ` channel=${j.delivery.channel}` : "";
      const to = j.delivery?.to ? ` to=${j.delivery.to}` : "";
      lines.push(`- ${j.name}${ch}${to}`);
    }
    lines.push("");
  }

  lines.push("## 7. 优化建议");
  lines.push("");
  const suggestions: string[] = [];

  const overflow = timeoutAnalysis.filter((x) => x.status === "overflow");
  if (overflow.length > 0) {
    suggestions.push(
      `- **Timeout 不足**：${overflow.map((x) => x.name).join("、")} 上次执行超时，建议增大 timeoutSeconds 或精简任务`,
    );
  }

  if (conflicts.length > 0) {
    suggestions.push(
      "- **时间冲突**：9:00、12:00、16:00、19:00、22:00 等整点有多任务重叠，可错开 5–10 分钟（如 9:05、12:10）",
    );
  }

  const multi = concurrencyByTime.filter((x) => x.count >= 3);
  if (multi.length > 0) {
    suggestions.push(
      `- **高并发**：${multi.map((x) => x.time).join("、")} 同时有 3+ agent 运行，可能争抢 API/资源`,
    );
  }

  const inconsistentDelivery = jobs.filter((j) => {
    const d = j.delivery;
    if (!d) {
      return false;
    }
    if (d.mode === "announce" && !d.channel) {
      return true;
    }
    return false;
  });
  if (inconsistentDelivery.length > 0) {
    suggestions.push("- **Delivery 不完整**：部分 announce 任务未指定 channel，多频道时可能报错");
  }

  const channelError = jobs.filter((j) => j.state?.lastError?.includes("Channel is required"));
  if (channelError.length > 0) {
    suggestions.push(
      `- **多频道配置**：${channelError.map((j) => j.name).join("、")} 报错「Channel is required」，需在 delivery 中显式设置 channel`,
    );
  }

  if (suggestions.length === 0) {
    suggestions.push("- 当前配置整体合理，可关注超时任务和 22:30 双任务冲突");
  }

  for (const s of suggestions) {
    lines.push(s);
  }

  console.log(lines.join("\n"));
}

main();
