/**
 * Task state auditor — reads task-state.json from agent workspaces and
 * audit-config.json to detect stalled/abandoned tasks and unbacked commitments.
 */

import fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CommitmentTracker } from "./commitment-tracker.js";

// ============================================================================
// Audit config (persisted at ~/.openclaw/shared/audit-config.json)
// ============================================================================

export type AuditConfig = {
  version: number;
  intervalMinutes: number;
  auditorAgentId: string;
  stalledThresholdMinutes: number;
  abandonedThresholdMinutes: number;
  delivery: {
    channel: string;
    to: string;
  };
};

const DEFAULT_AUDIT_CONFIG: AuditConfig = {
  version: 1,
  intervalMinutes: 60,
  auditorAgentId: "main",
  stalledThresholdMinutes: 30,
  abandonedThresholdMinutes: 120,
  delivery: {
    channel: "telegram",
    to: "-1003744627046",
  },
};

export function getAuditConfigPath(): string {
  return join(homedir(), ".openclaw", "shared", "audit-config.json");
}

export async function loadAuditConfig(): Promise<AuditConfig> {
  try {
    const raw = await fs.promises.readFile(getAuditConfigPath(), "utf-8");
    return { ...DEFAULT_AUDIT_CONFIG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_AUDIT_CONFIG };
  }
}

export async function saveAuditConfig(config: AuditConfig): Promise<void> {
  const configPath = getAuditConfigPath();
  await fs.promises.mkdir(join(configPath, ".."), { recursive: true });
  await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2), "utf-8");
}

// ============================================================================
// Task state (persisted per-agent at workspace-{agent}/task-state.json)
// ============================================================================

export type TaskStatus = "in_progress" | "completed" | "failed";

export type TaskEntry = {
  id: string;
  name: string;
  status: TaskStatus;
  steps?: string[];
  startedAt: string;
  lastActivityAt: string;
  completedAt?: string;
  error?: string;
};

export type TaskState = {
  tasks: TaskEntry[];
};

async function readTaskState(workspaceDir: string): Promise<TaskState> {
  try {
    const raw = await fs.promises.readFile(join(workspaceDir, "task-state.json"), "utf-8");
    return JSON.parse(raw) as TaskState;
  } catch {
    return { tasks: [] };
  }
}

// ============================================================================
// Audit results
// ============================================================================

export type StalledTask = TaskEntry & { agentId: string; stalledMinutes: number };

export type AuditResult = {
  timestamp: string;
  stalledTasks: StalledTask[];
  abandonedTasks: StalledTask[];
  unbackedCommitments: Array<{
    agentId: string;
    commitment: string;
    category: string;
    timestamp: string;
  }>;
  cronFailures: Array<{ jobName: string; agentId: string; status: string }>;
};

// ============================================================================
// Auditor
// ============================================================================

export class TaskAuditor {
  private openclawDir: string;

  constructor(openclawDir?: string) {
    this.openclawDir = openclawDir ?? join(homedir(), ".openclaw");
  }

  /** Run a full audit across all agent workspaces */
  async audit(commitmentTracker?: CommitmentTracker): Promise<AuditResult> {
    const config = await loadAuditConfig();
    const now = Date.now();
    const stalledThresholdMs = config.stalledThresholdMinutes * 60_000;
    const abandonedThresholdMs = config.abandonedThresholdMinutes * 60_000;

    const result: AuditResult = {
      timestamp: new Date().toISOString(),
      stalledTasks: [],
      abandonedTasks: [],
      unbackedCommitments: [],
      cronFailures: [],
    };

    // Discover agent workspaces
    const agentIds = await this.discoverAgents();

    // Check task states
    for (const agentId of agentIds) {
      const wsDir = join(this.openclawDir, `workspace-${agentId}`);
      const taskState = await readTaskState(wsDir);

      for (const task of taskState.tasks) {
        if (task.status !== "in_progress") continue;
        const lastActivity = new Date(task.lastActivityAt).getTime();
        const elapsedMs = now - lastActivity;
        const elapsedMinutes = Math.round(elapsedMs / 60_000);

        if (elapsedMs >= abandonedThresholdMs) {
          result.abandonedTasks.push({ ...task, agentId, stalledMinutes: elapsedMinutes });
        } else if (elapsedMs >= stalledThresholdMs) {
          result.stalledTasks.push({ ...task, agentId, stalledMinutes: elapsedMinutes });
        }
      }
    }

    // Check unbacked commitments (last 24h)
    if (commitmentTracker) {
      const since = now - 24 * 60 * 60_000;
      const unbacked = await commitmentTracker.readUnbackedSince(since);
      result.unbackedCommitments = unbacked.map((e) => ({
        agentId: e.agentId ?? "unknown",
        commitment: e.commitment,
        category: e.category,
        timestamp: e.timestamp,
      }));
    }

    // Check cron failures
    await this.checkCronFailures(result);

    return result;
  }

  /** Check current agent's stalled tasks (for agent_end inline warning) */
  async checkStalledForAgent(agentId: string, thresholdMinutes = 30): Promise<StalledTask[]> {
    const wsDir = join(this.openclawDir, `workspace-${agentId}`);
    const taskState = await readTaskState(wsDir);
    const now = Date.now();
    const thresholdMs = thresholdMinutes * 60_000;
    const stalled: StalledTask[] = [];

    for (const task of taskState.tasks) {
      if (task.status !== "in_progress") continue;
      const lastActivity = new Date(task.lastActivityAt).getTime();
      const elapsedMs = now - lastActivity;
      if (elapsedMs >= thresholdMs) {
        stalled.push({
          ...task,
          agentId,
          stalledMinutes: Math.round(elapsedMs / 60_000),
        });
      }
    }

    return stalled;
  }

  /** Format audit result as a human-readable report */
  formatReport(result: AuditResult): string {
    const lines: string[] = [];

    if (
      result.stalledTasks.length === 0 &&
      result.abandonedTasks.length === 0 &&
      result.unbackedCommitments.length === 0 &&
      result.cronFailures.length === 0
    ) {
      return "HEARTBEAT_OK";
    }

    lines.push(`--- Task Audit Report (${result.timestamp}) ---\n`);

    if (result.abandonedTasks.length > 0) {
      lines.push(`[ABANDONED] ${result.abandonedTasks.length} task(s) abandoned:`);
      for (const t of result.abandonedTasks) {
        lines.push(`  - [${t.agentId}] "${t.name}" — stalled ${t.stalledMinutes}min`);
      }
      lines.push("");
    }

    if (result.stalledTasks.length > 0) {
      lines.push(`[STALLED] ${result.stalledTasks.length} task(s) stalled:`);
      for (const t of result.stalledTasks) {
        lines.push(`  - [${t.agentId}] "${t.name}" — stalled ${t.stalledMinutes}min`);
      }
      lines.push("");
    }

    if (result.unbackedCommitments.length > 0) {
      lines.push(`[UNBACKED] ${result.unbackedCommitments.length} commitment(s) not fulfilled:`);
      for (const c of result.unbackedCommitments) {
        lines.push(`  - [${c.agentId}] "${c.commitment}" (${c.category}) at ${c.timestamp}`);
      }
      lines.push("");
    }

    if (result.cronFailures.length > 0) {
      lines.push(`[CRON_FAIL] ${result.cronFailures.length} cron job(s) failed:`);
      for (const j of result.cronFailures) {
        lines.push(`  - [${j.agentId}] "${j.jobName}" — ${j.status}`);
      }
    }

    return lines.join("\n");
  }

  private async discoverAgents(): Promise<string[]> {
    const agents: string[] = [];
    try {
      const entries = await fs.promises.readdir(this.openclawDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith("workspace-")) {
          agents.push(entry.name.replace("workspace-", ""));
        }
      }
    } catch {
      // dir might not exist
    }
    return agents;
  }

  private async checkCronFailures(result: AuditResult): Promise<void> {
    try {
      const cronPath = join(this.openclawDir, "cron", "jobs.json");
      const raw = await fs.promises.readFile(cronPath, "utf-8");
      const data = JSON.parse(raw) as { jobs: Array<Record<string, unknown>> };

      for (const job of data.jobs ?? []) {
        const state = job.state as Record<string, unknown> | undefined;
        if (state?.lastRunStatus === "error") {
          result.cronFailures.push({
            jobName: (job.name as string) ?? (job.id as string) ?? "unknown",
            agentId: (job.agentId as string) ?? "unknown",
            status: `error: ${(state.lastRunError as string) ?? "unknown"}`,
          });
        }
      }
    } catch {
      // cron file might not exist
    }
  }
}
