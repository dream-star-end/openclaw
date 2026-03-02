import fs from "node:fs";
import { dirname, join } from "node:path";

// ============================================================================
// Workflow Tracker
// ============================================================================

/**
 * Tracks sequences of tool calls to identify recurring workflow patterns.
 * When a pattern is detected N times, it gets promoted to the user profile's
 * commonPatterns list, allowing the agent to proactively suggest next steps.
 */

export type ToolCallRecord = {
  toolName: string;
  timestamp: number;
};

export type WorkflowPattern = {
  sequence: string[];
  count: number;
  lastSeen: string;
  label?: string;
};

const WORKFLOW_FILENAME = "workflow-patterns.json";

// Minimum sequence length worth tracking
const MIN_SEQUENCE_LENGTH = 2;
// Maximum sequence length to track (avoid combinatorial explosion)
const MAX_SEQUENCE_LENGTH = 5;
// Minimum occurrences before a pattern is considered "learned"
const PROMOTION_THRESHOLD = 3;

export class WorkflowTracker {
  private filePath: string;
  private currentSession: ToolCallRecord[] = [];

  constructor(workspaceDir: string) {
    this.filePath = join(workspaceDir, WORKFLOW_FILENAME);
  }

  recordToolCall(toolName: string): void {
    // Skip internal/utility tools that don't indicate user intent
    if (isInternalTool(toolName)) return;

    this.currentSession.push({
      toolName,
      timestamp: Date.now(),
    });
  }

  /**
   * At session end, extract subsequences from the tool call history
   * and update pattern counts.
   */
  async flushSession(): Promise<WorkflowPattern[]> {
    if (this.currentSession.length < MIN_SEQUENCE_LENGTH) {
      this.currentSession = [];
      return [];
    }

    const toolNames = this.currentSession.map((r) => r.toolName);
    const subsequences = extractSubsequences(toolNames);
    const existingPatterns = await this.loadPatterns();
    const today = new Date().toISOString().split("T")[0];

    for (const seq of subsequences) {
      const key = seq.join(" -> ");
      const existing = existingPatterns.find((p) => p.sequence.join(" -> ") === key);
      if (existing) {
        existing.count++;
        existing.lastSeen = today;
      } else {
        existingPatterns.push({ sequence: seq, count: 1, lastSeen: today });
      }
    }

    // Prune patterns that haven't been seen in 30 days and have low counts
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const pruned = existingPatterns.filter((p) => {
      const lastSeenMs = new Date(p.lastSeen).getTime();
      return p.count >= PROMOTION_THRESHOLD || lastSeenMs > cutoff;
    });

    await this.savePatterns(pruned);
    this.currentSession = [];

    return pruned.filter((p) => p.count >= PROMOTION_THRESHOLD);
  }

  /**
   * Get patterns that have been seen enough times to be "promoted".
   */
  async getLearnedPatterns(): Promise<WorkflowPattern[]> {
    const patterns = await this.loadPatterns();
    return patterns.filter((p) => p.count >= PROMOTION_THRESHOLD);
  }

  private async loadPatterns(): Promise<WorkflowPattern[]> {
    try {
      const raw = await fs.promises.readFile(this.filePath, "utf-8");
      return JSON.parse(raw) as WorkflowPattern[];
    } catch {
      return [];
    }
  }

  private async savePatterns(patterns: WorkflowPattern[]): Promise<void> {
    const dir = dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true });

    // Keep at most 100 patterns
    const capped = patterns.sort((a, b) => b.count - a.count).slice(0, 100);

    await fs.promises.writeFile(this.filePath, JSON.stringify(capped, null, 2), "utf-8");
  }
}

// ============================================================================
// Helpers
// ============================================================================

function extractSubsequences(toolNames: string[]): string[][] {
  const subsequences: string[][] = [];
  const dedupedNames = deduplicateConsecutive(toolNames);

  for (
    let len = MIN_SEQUENCE_LENGTH;
    len <= Math.min(MAX_SEQUENCE_LENGTH, dedupedNames.length);
    len++
  ) {
    for (let i = 0; i <= dedupedNames.length - len; i++) {
      subsequences.push(dedupedNames.slice(i, i + len));
    }
  }

  return subsequences;
}

/** Remove consecutive duplicate tool calls (e.g. [read, read, write] -> [read, write]) */
function deduplicateConsecutive(names: string[]): string[] {
  return names.filter((name, i) => i === 0 || name !== names[i - 1]);
}

const INTERNAL_TOOLS = new Set([
  "memory_search",
  "memory_get",
  "memory_recall",
  "memory_store",
  "memory_forget",
  "profile_view",
  "profile_update",
  "profile_reset",
]);

function isInternalTool(name: string): boolean {
  return INTERNAL_TOOLS.has(name);
}
