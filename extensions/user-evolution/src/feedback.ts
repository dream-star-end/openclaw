import fs from "node:fs";
import { dirname, join } from "node:path";

// ============================================================================
// Feedback Detection & Storage
// ============================================================================

export type FeedbackType = "positive" | "negative" | "correction";

export type FeedbackEntry = {
  timestamp: string;
  type: FeedbackType;
  source: "implicit" | "explicit";
  userMessage: string;
  assistantMessage?: string;
  reason?: string;
  sessionKey?: string;
};

const FEEDBACK_FILENAME = "feedback-store.jsonl";

// Patterns that indicate the user is correcting the assistant
const NEGATIVE_PATTERNS = [
  /不是这样/,
  /不对/,
  /错了/,
  /你搞错了/,
  /不是我要的/,
  /我说的是/,
  /你理解错了/,
  /别这样做/,
  /不要这样/,
  /重新来/,
  /再试一次/,
  /no[,.]?\s*(that'?s)?\s*(not|wrong)/i,
  /you('re| are)\s*(wrong|mistaken)/i,
  /that'?s\s*(not|wrong|incorrect)/i,
  /i (said|meant|asked for)/i,
  /don'?t\s+do\s+(that|this|it)/i,
  /try again/i,
  /not what i (wanted|asked|meant)/i,
  /please\s+(stop|don'?t)/i,
];

// Patterns that indicate positive feedback
const POSITIVE_PATTERNS = [
  /太好了/,
  /很好/,
  /完美/,
  /不错/,
  /就是这样/,
  /对的/,
  /正确/,
  /非常好/,
  /棒/,
  /做得好/,
  /perfect/i,
  /great\s*(job|work)?/i,
  /exactly\s*(what i wanted)?/i,
  /that'?s\s*(right|correct|it)/i,
  /well done/i,
  /nice\s*(job|work)?/i,
  /love\s*it/i,
  /awesome/i,
];

export function detectImplicitFeedback(
  userMessage: string,
): { type: FeedbackType; confidence: number } | null {
  if (userMessage.length < 2 || userMessage.length > 500) {
    return null;
  }

  for (const pattern of NEGATIVE_PATTERNS) {
    if (pattern.test(userMessage)) {
      return { type: "negative", confidence: 0.7 };
    }
  }

  for (const pattern of POSITIVE_PATTERNS) {
    if (pattern.test(userMessage)) {
      return { type: "positive", confidence: 0.6 };
    }
  }

  return null;
}

// ============================================================================
// Feedback Store
// ============================================================================

export class FeedbackStore {
  private filePath: string;
  private maxEntries: number;

  constructor(workspaceDir: string, maxEntries = 500) {
    this.filePath = join(workspaceDir, FEEDBACK_FILENAME);
    this.maxEntries = maxEntries;
  }

  async append(entry: FeedbackEntry): Promise<void> {
    const dir = dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true });
    const line = JSON.stringify(entry) + "\n";
    await fs.promises.appendFile(this.filePath, line, "utf-8");
    await this.rotateIfNeeded();
  }

  /** Truncate to the most recent maxEntries when the file grows too large */
  private async rotateIfNeeded(): Promise<void> {
    try {
      const all = await this.readAll();
      if (all.length <= this.maxEntries) return;
      const kept = all.slice(-this.maxEntries);
      const content = kept.map((e) => JSON.stringify(e)).join("\n") + "\n";
      await fs.promises.writeFile(this.filePath, content, "utf-8");
    } catch {
      // non-critical
    }
  }

  async readAll(): Promise<FeedbackEntry[]> {
    try {
      const content = await fs.promises.readFile(this.filePath, "utf-8");
      return content
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as FeedbackEntry);
    } catch {
      return [];
    }
  }

  async readRecent(count: number): Promise<FeedbackEntry[]> {
    const all = await this.readAll();
    return all.slice(-count);
  }

  async count(): Promise<number> {
    const all = await this.readAll();
    return all.length;
  }

  getPath(): string {
    return this.filePath;
  }
}
