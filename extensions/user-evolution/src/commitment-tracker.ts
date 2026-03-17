/**
 * Tracks agent commitments and detects unfulfilled promises.
 *
 * Three commitment categories:
 * - scheduling: periodic actions ("I'll check every 30 minutes") — must use cron.add
 * - action: immediate tasks ("I'll write an article") — must have matching tool calls
 * - delivery: future output ("I'll send you the results") — must have matching tool calls
 */

import fs from "node:fs";
import path from "node:path";

export type CommitmentCategory = "scheduling" | "action" | "delivery";

type CommitmentPattern = {
  pattern: RegExp;
  category: CommitmentCategory;
};

const COMMITMENT_PATTERNS: CommitmentPattern[] = [
  // --- Scheduling: periodic / recurring promises ---
  {
    pattern:
      /\b(?:i\s*[''\u2019]?ll|i will)\s+(?:make sure to\s+)?(?:remember|remind|ping|follow up|follow-up|check back|circle back)\b/i,
    category: "scheduling",
  },
  {
    pattern: /\b(?:i\s*[''\u2019]?ll|i will)\s+(?:set|create|schedule)\s+(?:a\s+)?reminder\b/i,
    category: "scheduling",
  },
  {
    pattern:
      /(?:我会|我将|我来|让我).{0,10}(?:定期|定时|每隔|每\s*\d+\s*(?:分钟|小时|天)).{0,15}(?:汇报|反馈|检查|提醒|通知|报告|更新)/,
    category: "scheduling",
  },
  {
    pattern:
      /(?:每|每隔)\s*\d+\s*(?:分钟|小时|天).{0,10}(?:给你|向你|跟你).{0,10}(?:汇报|反馈|更新|报告)/,
    category: "scheduling",
  },
  {
    pattern: /(?:我会|我将|让我).{0,6}(?:持续|一直|不断).{0,10}(?:监控|跟踪|关注|观察)/,
    category: "scheduling",
  },

  // --- Action: immediate task promises ---
  {
    pattern:
      /(?:我会|我来|我马上|我立刻|我稍后|让我来|等我|接下来我).{0,20}(?:写|搜索|分析|查找|创作|生成|发送|整理|总结|更新|处理|完成|检查|研究|发布|编辑|修改|优化)/,
    category: "action",
  },
  {
    pattern:
      /\b(?:i\s*[''\u2019]?ll|i will|let me)\s+(?:write|search|analyze|create|generate|send|summarize|update|finish|check|publish|edit|fix|optimize|process)\b/i,
    category: "action",
  },

  // --- Delivery: promises to return results ---
  {
    pattern: /(?:我会|我将).{0,30}(?:告诉你|通知你|汇报|给你|发给你|反馈给你|回复你|回报你)/,
    category: "delivery",
  },
  {
    pattern: /(?:稍后|等会儿|待会|一会儿|马上就).{0,15}(?:给你|告诉你|发给你|完成|处理|回复)/,
    category: "delivery",
  },
  {
    pattern:
      /\b(?:i\s*[''\u2019]?ll|i will)\s+(?:get back to you|let you know|send you|report|notify you|share .{0,15} with you)\b/i,
    category: "delivery",
  },
];

// Maps commitment categories to tool names that would satisfy them
const ACTION_TOOL_MATCHERS: Record<string, string[]> = {
  write: ["fs.write", "fs.patch", "exec"],
  search: ["web.search", "web.fetch"],
  analyze: ["web.search", "web.fetch", "fs.read", "exec"],
  create: ["fs.write", "exec"],
  generate: ["fs.write", "exec"],
  send: ["exec"],
  summarize: ["fs.write"],
  update: ["fs.write", "fs.patch"],
  publish: ["exec"],
  edit: ["fs.write", "fs.patch"],
  fix: ["fs.write", "fs.patch", "exec"],
  写: ["fs.write", "fs.patch", "exec"],
  搜索: ["web.search", "web.fetch"],
  分析: ["web.search", "web.fetch", "fs.read"],
  创作: ["fs.write", "exec"],
  生成: ["fs.write", "exec"],
  发送: ["exec"],
  发布: ["exec"],
  总结: ["fs.write"],
  更新: ["fs.write", "fs.patch"],
  处理: ["fs.write", "exec"],
  完成: ["fs.write", "exec"],
};

export type CommitmentEntry = {
  timestamp: string;
  agentId?: string;
  commitment: string;
  category: CommitmentCategory;
  cronAdded: boolean;
  toolBacked: boolean;
  channel?: string;
};

export type DetectedCommitment = {
  text: string;
  category: CommitmentCategory;
};

export class CommitmentTracker {
  private logPath: string;
  private cronAddedThisTurn = false;
  private toolCallsThisTurn: string[] = [];

  constructor(workspaceDir: string) {
    const dataDir = path.join(workspaceDir, ".openclaw-evolution");
    this.logPath = path.join(dataDir, "commitment-log.jsonl");
  }

  /** Call when cron.add is detected in after_tool_call */
  markCronAdded(): void {
    this.cronAddedThisTurn = true;
  }

  /** Record a tool call made during this turn */
  recordToolCall(toolName: string): void {
    this.toolCallsThisTurn.push(toolName);
  }

  /** Reset per-turn state at the start of a new agent turn */
  resetTurn(): void {
    this.cronAddedThisTurn = false;
    this.toolCallsThisTurn = [];
  }

  /** Whether cron.add was called this turn */
  hasCronAdd(): boolean {
    return this.cronAddedThisTurn;
  }

  /** Get all tool calls recorded this turn */
  getToolCalls(): readonly string[] {
    return this.toolCallsThisTurn;
  }

  /**
   * Check if a commitment is backed by tool calls made this turn.
   * Scheduling commitments require cron.add; action/delivery commitments
   * require at least one matching tool call.
   */
  isCommitmentBacked(commitment: DetectedCommitment): boolean {
    if (commitment.category === "scheduling") {
      return this.cronAddedThisTurn;
    }

    // For action/delivery, check if any tool call matches the commitment verb
    const commitText = commitment.text.toLowerCase();
    for (const [keyword, tools] of Object.entries(ACTION_TOOL_MATCHERS)) {
      if (commitText.includes(keyword)) {
        if (this.toolCallsThisTurn.some((t) => tools.includes(t))) {
          return true;
        }
      }
    }

    // If we had any tool calls at all, give benefit of the doubt for action/delivery
    return this.toolCallsThisTurn.length > 0;
  }

  /**
   * Scan text for commitments of all categories.
   * Returns matched commitment snippets with their categories.
   * Filters out truncated fragments (mid-sentence quote endings).
   */
  detectCommitments(text: string): DetectedCommitment[] {
    const matches: DetectedCommitment[] = [];
    const seen = new Set<string>();
    for (const { pattern, category } of COMMITMENT_PATTERNS) {
      const match = pattern.exec(text);
      if (match && !seen.has(match[0])) {
        const captured = match[0].trim();
        // Skip if the match looks truncated (ends with unmatched quotes)
        if (/["\u201c\u201d\u2018\u2019]$/.test(captured)) continue;
        seen.add(captured);
        matches.push({ text: captured, category });
      }
    }
    return matches;
  }

  /** Record an unbacked commitment to the log file */
  async recordUnbacked(entry: CommitmentEntry): Promise<void> {
    const dir = path.dirname(this.logPath);
    await fs.promises.mkdir(dir, { recursive: true });
    const line = JSON.stringify(entry) + "\n";
    await fs.promises.appendFile(this.logPath, line, "utf-8");
  }

  /** Read all commitment entries */
  async readAll(): Promise<CommitmentEntry[]> {
    try {
      const raw = await fs.promises.readFile(this.logPath, "utf-8");
      return raw
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line) as CommitmentEntry;
          } catch {
            return null;
          }
        })
        .filter((e): e is CommitmentEntry => e !== null);
    } catch {
      return [];
    }
  }

  /**
   * Read unbacked entries within a time window.
   * Entries must be at least `cooldownMs` old to allow time for
   * tool calls in subsequent turns before flagging as unbacked.
   */
  async readUnbackedSince(sinceMs: number, cooldownMs = 60 * 60_000): Promise<CommitmentEntry[]> {
    const all = await this.readAll();
    const cutoff = new Date(sinceMs).toISOString();
    const cooldownCutoff = new Date(Date.now() - cooldownMs).toISOString();
    return all.filter(
      (e) =>
        !e.cronAdded && !e.toolBacked && e.timestamp >= cutoff && e.timestamp <= cooldownCutoff,
    );
  }

  /** Count unbacked commitments (for reflection threshold) */
  async countUnbacked(): Promise<number> {
    const all = await this.readAll();
    return all.filter((e) => !e.cronAdded && !e.toolBacked).length;
  }

  getLogPath(): string {
    return this.logPath;
  }
}
