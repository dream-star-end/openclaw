/**
 * Tracks agent scheduling commitments and detects unfulfilled promises.
 *
 * When an agent says "I'll check every 30 minutes" but doesn't call cron.add,
 * we record this as an unbacked commitment for feedback/reflection.
 */

import fs from "node:fs";
import path from "node:path";

const COMMITMENT_PATTERNS: RegExp[] = [
  // English
  /\b(?:i\s*[''\u2019]?ll|i will)\s+(?:make sure to\s+)?(?:remember|remind|ping|follow up|follow-up|check back|circle back)\b/i,
  /\b(?:i\s*[''\u2019]?ll|i will)\s+(?:set|create|schedule)\s+(?:a\s+)?reminder\b/i,
  // Chinese: periodic + action verbs
  /(?:我会|我将|我来|让我).{0,10}(?:定期|定时|每隔|每\s*\d+\s*(?:分钟|小时|天)).{0,15}(?:汇报|反馈|检查|提醒|通知|报告|更新)/,
  /(?:每|每隔)\s*\d+\s*(?:分钟|小时|天).{0,10}(?:给你|向你|跟你).{0,10}(?:汇报|反馈|更新|报告)/,
  /(?:我会|我将|让我).{0,6}(?:持续|一直|不断).{0,10}(?:监控|跟踪|关注|观察)/,
];

export type CommitmentEntry = {
  timestamp: string;
  agentId?: string;
  commitment: string;
  cronAdded: boolean;
  channel?: string;
};

export class CommitmentTracker {
  private logPath: string;
  private cronAddedThisTurn = false;

  constructor(workspaceDir: string) {
    const dataDir = path.join(workspaceDir, ".openclaw-evolution");
    this.logPath = path.join(dataDir, "commitment-log.jsonl");
  }

  /** Call when cron.add is detected in after_tool_call */
  markCronAdded(): void {
    this.cronAddedThisTurn = true;
  }

  /** Reset per-turn state at the start of a new agent turn */
  resetTurn(): void {
    this.cronAddedThisTurn = false;
  }

  /** Whether cron.add was called this turn */
  hasCronAdd(): boolean {
    return this.cronAddedThisTurn;
  }

  /**
   * Scan text for scheduling commitments.
   * Returns matched commitment snippets, or empty array if none found.
   */
  detectCommitments(text: string): string[] {
    const matches: string[] = [];
    for (const pattern of COMMITMENT_PATTERNS) {
      const match = pattern.exec(text);
      if (match) {
        matches.push(match[0]);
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

  /** Count unbacked commitments (for reflection threshold) */
  async countUnbacked(): Promise<number> {
    const all = await this.readAll();
    return all.filter((e) => !e.cronAdded).length;
  }
}
