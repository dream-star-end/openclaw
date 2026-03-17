import fs from "node:fs";
import { dirname, join } from "node:path";

// ============================================================================
// User Profile Data Model
// ============================================================================

export type CodeStyle = {
  naming?: string;
  comments?: string;
  formatting?: string;
};

export type StyleProfile = {
  language?: string;
  formality?: "formal" | "casual" | "neutral";
  detailLevel?: "verbose" | "concise" | "balanced";
  codeStyle?: CodeStyle;
};

export type DomainKnowledge = {
  techStack?: string[];
  projects?: Array<{ name: string; role?: string }>;
  expertise?: string[];
};

export type WorkflowPreference = {
  gitFlow?: string;
  testFirst?: boolean;
  preferredTools?: string[];
  commonPatterns?: string[];
};

export type Correction = {
  pattern: string;
  learned: string;
  count: number;
};

export type UserProfile = {
  style: StyleProfile;
  domain: DomainKnowledge;
  workflow: WorkflowPreference;
  corrections: Correction[];
  lastUpdated: string;
  version: number;
};

export function createEmptyProfile(): UserProfile {
  return {
    style: {},
    domain: {},
    workflow: {},
    corrections: [],
    lastUpdated: new Date().toISOString(),
    version: 1,
  };
}

// ============================================================================
// Profile Store (JSON file persistence)
// ============================================================================

const PROFILE_FILENAME = "user-profile.json";

export class ProfileStore {
  private profilePath: string;
  private profile: UserProfile | null = null;

  constructor(workspaceDir: string) {
    this.profilePath = join(workspaceDir, PROFILE_FILENAME);
  }

  async load(): Promise<UserProfile> {
    if (this.profile) {
      return this.profile;
    }

    try {
      const raw = await fs.promises.readFile(this.profilePath, "utf-8");
      this.profile = JSON.parse(raw) as UserProfile;
      return this.profile;
    } catch {
      this.profile = createEmptyProfile();
      return this.profile;
    }
  }

  async save(profile: UserProfile): Promise<void> {
    profile.lastUpdated = new Date().toISOString();
    this.profile = profile;

    const dir = dirname(this.profilePath);
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(this.profilePath, JSON.stringify(profile, null, 2), "utf-8");
  }

  async mergeUpdate(partial: Partial<UserProfile>): Promise<UserProfile> {
    const current = await this.load();
    const updated = deepMergeProfile(current, partial);
    await this.save(updated);
    return updated;
  }

  async reset(): Promise<UserProfile> {
    const fresh = createEmptyProfile();
    await this.save(fresh);
    return fresh;
  }

  getPath(): string {
    return this.profilePath;
  }
}

// ============================================================================
// Profile Merge Logic
// ============================================================================

function deepMergeProfile(base: UserProfile, patch: Partial<UserProfile>): UserProfile {
  const merged = { ...base };

  if (patch.style) {
    merged.style = { ...base.style, ...patch.style };
    if (patch.style.codeStyle) {
      merged.style.codeStyle = { ...(base.style.codeStyle ?? {}), ...patch.style.codeStyle };
    }
  }

  if (patch.domain) {
    merged.domain = { ...base.domain };
    if (patch.domain.techStack) {
      merged.domain.techStack = dedup([
        ...(base.domain.techStack ?? []),
        ...patch.domain.techStack,
      ]);
    }
    if (patch.domain.projects) {
      merged.domain.projects = mergeProjects(base.domain.projects ?? [], patch.domain.projects);
    }
    if (patch.domain.expertise) {
      merged.domain.expertise = dedup([
        ...(base.domain.expertise ?? []),
        ...patch.domain.expertise,
      ]);
    }
  }

  if (patch.workflow) {
    merged.workflow = { ...base.workflow, ...patch.workflow };
    if (patch.workflow.preferredTools) {
      merged.workflow.preferredTools = dedup([
        ...(base.workflow.preferredTools ?? []),
        ...patch.workflow.preferredTools,
      ]);
    }
    if (patch.workflow.commonPatterns) {
      merged.workflow.commonPatterns = dedup([
        ...(base.workflow.commonPatterns ?? []),
        ...patch.workflow.commonPatterns,
      ]);
    }
  }

  if (patch.corrections) {
    merged.corrections = mergeCorrections(base.corrections, patch.corrections);
  }

  merged.version = (base.version ?? 0) + 1;
  return merged;
}

function dedup(arr: string[]): string[] {
  return [...new Set(arr)];
}

function mergeProjects(
  base: Array<{ name: string; role?: string }>,
  patch: Array<{ name: string; role?: string }>,
): Array<{ name: string; role?: string }> {
  const byName = new Map(base.map((p) => [p.name.toLowerCase(), p]));
  for (const p of patch) {
    const key = p.name.toLowerCase();
    const existing = byName.get(key);
    byName.set(key, existing ? { ...existing, ...p } : p);
  }
  return [...byName.values()];
}

const MAX_CORRECTIONS = 30;

function mergeCorrections(base: Correction[], patch: Correction[]): Correction[] {
  const byPattern = new Map(base.map((c) => [c.pattern.toLowerCase(), c]));
  for (const c of patch) {
    const key = c.pattern.toLowerCase();
    const existing = byPattern.get(key);
    if (existing) {
      existing.count = Math.max(existing.count, c.count);
      existing.learned = c.learned;
    } else {
      byPattern.set(key, { ...c });
    }
  }
  const all = [...byPattern.values()];
  if (all.length <= MAX_CORRECTIONS) return all;
  // Keep highest-count corrections when the list grows too large
  return all.sort((a, b) => b.count - a.count).slice(0, MAX_CORRECTIONS);
}

// ============================================================================
// Profile Summary (for system prompt injection)
// ============================================================================

export function profileToSummary(profile: UserProfile): string {
  const sections: string[] = [];

  const { style } = profile;
  if (style.language || style.formality || style.detailLevel || style.codeStyle) {
    const parts: string[] = [];
    if (style.language) parts.push(`Language: ${style.language}`);
    if (style.formality) parts.push(`Tone: ${style.formality}`);
    if (style.detailLevel) parts.push(`Detail: ${style.detailLevel}`);
    if (style.codeStyle) {
      const cs = style.codeStyle;
      const csParts: string[] = [];
      if (cs.naming) csParts.push(`naming=${cs.naming}`);
      if (cs.comments) csParts.push(`comments=${cs.comments}`);
      if (cs.formatting) csParts.push(`formatting=${cs.formatting}`);
      if (csParts.length > 0) parts.push(`Code style: ${csParts.join(", ")}`);
    }
    sections.push(`Style: ${parts.join("; ")}`);
  }

  const { domain } = profile;
  if (domain.techStack?.length || domain.expertise?.length || domain.projects?.length) {
    const parts: string[] = [];
    if (domain.techStack?.length) parts.push(`Stack: ${domain.techStack.join(", ")}`);
    if (domain.expertise?.length) parts.push(`Expertise: ${domain.expertise.join(", ")}`);
    if (domain.projects?.length) {
      parts.push(
        `Projects: ${domain.projects.map((p) => (p.role ? `${p.name} (${p.role})` : p.name)).join(", ")}`,
      );
    }
    sections.push(`Domain: ${parts.join("; ")}`);
  }

  const { workflow } = profile;
  if (workflow.gitFlow || workflow.preferredTools?.length || workflow.commonPatterns?.length) {
    const parts: string[] = [];
    if (workflow.gitFlow) parts.push(`Git: ${workflow.gitFlow}`);
    if (workflow.preferredTools?.length) parts.push(`Tools: ${workflow.preferredTools.join(", ")}`);
    if (workflow.commonPatterns?.length) {
      parts.push(`Patterns: ${workflow.commonPatterns.join(", ")}`);
    }
    sections.push(`Workflow: ${parts.join("; ")}`);
  }

  if (profile.corrections.length > 0) {
    const topCorrections = profile.corrections
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)
      .map((c) => `- ${c.pattern} (x${c.count})`);
    sections.push(`Learned corrections:\n${topCorrections.join("\n")}`);
  }

  if (sections.length === 0) {
    return "";
  }

  return sections.join("\n");
}
