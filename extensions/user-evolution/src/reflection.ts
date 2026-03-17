import fs from "node:fs";
import { dirname, join } from "node:path";
import type { FeedbackEntry, FeedbackStore } from "./feedback.js";
import type { Correction, ProfileStore, UserProfile } from "./profile.js";

// ============================================================================
// Reflection Engine
// ============================================================================

const RULES_FILENAME = "learned-rules.md";

/**
 * Analyzes accumulated feedback and updates the user profile and learned rules.
 * Triggered at session_end when enough feedback has accumulated.
 */
export class ReflectionEngine {
  private rulesPath: string;

  constructor(
    private profileStore: ProfileStore,
    private feedbackStore: FeedbackStore,
    workspaceDir: string,
  ) {
    this.rulesPath = join(workspaceDir, RULES_FILENAME);
  }

  async shouldReflect(minFeedbackCount: number): Promise<boolean> {
    const count = await this.feedbackStore.count();
    return count >= minFeedbackCount;
  }

  /**
   * Run a reflection cycle: analyze recent feedback, update profile corrections,
   * and regenerate learned-rules.md
   */
  async reflect(): Promise<{ rulesUpdated: boolean; correctionsAdded: number }> {
    const feedback = await this.feedbackStore.readAll();
    if (feedback.length === 0) {
      return { rulesUpdated: false, correctionsAdded: 0 };
    }

    const profile = await this.profileStore.load();

    // Extract correction patterns from negative feedback
    const newCorrections = this.extractCorrectionsFromFeedback(feedback);
    if (newCorrections.length > 0) {
      await this.profileStore.mergeUpdate({ corrections: newCorrections });
    }

    // Regenerate learned-rules.md from the updated profile
    const updatedProfile = await this.profileStore.load();
    const rulesUpdated = await this.generateRulesFile(updatedProfile);

    return { rulesUpdated, correctionsAdded: newCorrections.length };
  }

  private extractCorrectionsFromFeedback(feedback: FeedbackEntry[]): Correction[] {
    const negativeFeedback = feedback.filter(
      (f) => f.type === "negative" || f.type === "correction",
    );
    if (negativeFeedback.length === 0) return [];

    // Group similar negative feedback by user message patterns
    const patternCounts = new Map<string, number>();
    const today = new Date().toISOString().split("T")[0];

    for (const fb of negativeFeedback) {
      const normalized = fb.reason ?? fb.userMessage;
      if (!normalized || normalized.length < 3) continue;

      // Truncate to a reasonable pattern length
      const pattern = normalized.slice(0, 80).trim();
      patternCounts.set(pattern, (patternCounts.get(pattern) ?? 0) + 1);
    }

    // Only keep patterns that appeared multiple times (signal vs noise)
    const corrections: Correction[] = [];
    for (const [pattern, count] of patternCounts) {
      if (count >= 2) {
        corrections.push({ pattern, learned: today, count });
      }
    }

    return corrections;
  }

  /**
   * Generate learned-rules.md from the current profile state.
   * This file is injected into the system prompt for the agent to follow.
   */
  private async generateRulesFile(profile: UserProfile): Promise<boolean> {
    const rules = this.buildRulesContent(profile);
    if (!rules) return false;

    const dir = dirname(this.rulesPath);
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(this.rulesPath, rules, "utf-8");
    return true;
  }

  private buildRulesContent(profile: UserProfile): string | null {
    // Style/Domain/Workflow are already covered by <user-profile>; only emit
    // Corrections here to avoid duplicating tokens in the system prompt.
    if (profile.corrections.length === 0) return null;

    const sections: string[] = [];
    sections.push("# Learned Corrections");
    sections.push("");
    const sorted = [...profile.corrections].sort((a, b) => b.count - a.count);
    for (const c of sorted.slice(0, 20)) {
      sections.push(`- ${c.pattern} (x${c.count}, ${c.learned})`);
    }
    sections.push("");

    return sections.join("\n");
  }

  getRulesPath(): string {
    return this.rulesPath;
  }
}
