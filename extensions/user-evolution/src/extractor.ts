import type { UserProfile } from "./profile.js";

// ============================================================================
// Profile Extraction from Conversation Messages
// ============================================================================

/**
 * Extract user profile signals from conversation messages using pattern matching.
 * This is a lightweight, zero-cost alternative to LLM-based extraction.
 * Signals are merged into the existing profile incrementally.
 */
export function extractProfileSignals(userTexts: string[]): Partial<UserProfile> | null {
  if (userTexts.length === 0) return null;

  userTexts = userTexts.filter(
    (t) =>
      !t.includes("<scheduling-rules>") &&
      !t.includes("<user-profile>") &&
      !t.includes("<learned-rules>"),
  );
  if (userTexts.length === 0) return null;

  const combined = userTexts.join("\n");
  const signals: Partial<UserProfile> = {};
  let hasSignals = false;

  // --- Style detection ---
  const styleSignals = extractStyleSignals(combined);
  if (styleSignals) {
    signals.style = styleSignals;
    hasSignals = true;
  }

  // --- Domain detection ---
  const domainSignals = extractDomainSignals(combined);
  if (domainSignals) {
    signals.domain = domainSignals;
    hasSignals = true;
  }

  // --- Workflow detection ---
  const workflowSignals = extractWorkflowSignals(combined);
  if (workflowSignals) {
    signals.workflow = workflowSignals;
    hasSignals = true;
  }

  // --- Corrections detection ---
  const corrections = extractCorrections(userTexts);
  if (corrections.length > 0) {
    signals.corrections = corrections;
    hasSignals = true;
  }

  return hasSignals ? signals : null;
}

// ============================================================================
// Style Extraction
// ============================================================================

function extractStyleSignals(text: string): UserProfile["style"] | null {
  const style: UserProfile["style"] = {};
  let found = false;

  // Language detection via Unicode blocks
  const hasChinese = /[\u4e00-\u9fff]/.test(text);
  const hasJapanese = /[\u3040-\u309f\u30a0-\u30ff]/.test(text);
  const hasKorean = /[\uac00-\ud7af]/.test(text);

  if (hasChinese && !hasJapanese) {
    style.language = "zh-CN";
    found = true;
  } else if (hasJapanese) {
    style.language = "ja";
    found = true;
  } else if (hasKorean) {
    style.language = "ko";
    found = true;
  }

  // Explicit preference markers
  if (/简洁|concise|brief|短一?点/i.test(text)) {
    style.detailLevel = "concise";
    found = true;
  } else if (/详细|verbose|detailed|多说一?点/i.test(text)) {
    style.detailLevel = "verbose";
    found = true;
  }

  if (/不要注释|no comments|minimal comments|少写注释/i.test(text)) {
    style.codeStyle = { ...(style.codeStyle ?? {}), comments: "minimal" };
    found = true;
  }

  if (/camelCase/i.test(text)) {
    style.codeStyle = { ...(style.codeStyle ?? {}), naming: "camelCase" };
    found = true;
  } else if (/snake_case/i.test(text)) {
    style.codeStyle = { ...(style.codeStyle ?? {}), naming: "snake_case" };
    found = true;
  }

  return found ? style : null;
}

// ============================================================================
// Domain Extraction
// ============================================================================

const TECH_STACK_PATTERNS: Array<{ pattern: RegExp; tech: string }> = [
  { pattern: /\btypescript\b/i, tech: "TypeScript" },
  { pattern: /\bjavascript\b/i, tech: "JavaScript" },
  { pattern: /\breact\b/i, tech: "React" },
  { pattern: /\bvue\.?js?\b/i, tech: "Vue" },
  { pattern: /\bsvelte\b/i, tech: "Svelte" },
  { pattern: /\bnext\.?js\b/i, tech: "Next.js" },
  { pattern: /\bnode\.?js\b/i, tech: "Node.js" },
  { pattern: /\bpython\b/i, tech: "Python" },
  { pattern: /\brust\b/i, tech: "Rust" },
  { pattern: /\bgo\b/i, tech: "Go" },
  { pattern: /\bjava\b/i, tech: "Java" },
  { pattern: /\bswift\b/i, tech: "Swift" },
  { pattern: /\bkotlin\b/i, tech: "Kotlin" },
  { pattern: /\bdocker\b/i, tech: "Docker" },
  { pattern: /\bkubernetes\b|\bk8s\b/i, tech: "Kubernetes" },
  { pattern: /\bpostgres(?:ql)?\b/i, tech: "PostgreSQL" },
  { pattern: /\bmongodb\b/i, tech: "MongoDB" },
  { pattern: /\bredis\b/i, tech: "Redis" },
  { pattern: /\btailwind\b/i, tech: "Tailwind CSS" },
  { pattern: /\bgraphql\b/i, tech: "GraphQL" },
];

function extractDomainSignals(text: string): UserProfile["domain"] | null {
  const domain: UserProfile["domain"] = {};
  let found = false;

  const detectedTech: string[] = [];
  for (const { pattern, tech } of TECH_STACK_PATTERNS) {
    if (pattern.test(text)) {
      detectedTech.push(tech);
    }
  }

  // Only record tech stack when mentioned meaningfully (not just in passing)
  if (detectedTech.length >= 2) {
    domain.techStack = detectedTech;
    found = true;
  }

  return found ? domain : null;
}

// ============================================================================
// Workflow Extraction
// ============================================================================

const TOOL_PATTERNS: Array<{ pattern: RegExp; tool: string }> = [
  { pattern: /\bpnpm\b/, tool: "pnpm" },
  { pattern: /\bnpm\b/, tool: "npm" },
  { pattern: /\byarn\b/, tool: "yarn" },
  { pattern: /\bbun\b/, tool: "bun" },
  { pattern: /\bvitest\b/i, tool: "vitest" },
  { pattern: /\bjest\b/i, tool: "jest" },
  { pattern: /\bpytest\b/i, tool: "pytest" },
  { pattern: /\besbuild\b/i, tool: "esbuild" },
  { pattern: /\bvite\b/i, tool: "vite" },
  { pattern: /\bwebpack\b/i, tool: "webpack" },
  { pattern: /\btmux\b/i, tool: "tmux" },
  { pattern: /\bdocker compose\b/i, tool: "docker-compose" },
];

function extractWorkflowSignals(text: string): UserProfile["workflow"] | null {
  const workflow: UserProfile["workflow"] = {};
  let found = false;

  const detectedTools: string[] = [];
  for (const { pattern, tool } of TOOL_PATTERNS) {
    if (pattern.test(text)) {
      detectedTools.push(tool);
    }
  }

  if (detectedTools.length >= 2) {
    workflow.preferredTools = detectedTools;
    found = true;
  }

  // Git flow detection
  if (/trunk.?based/i.test(text)) {
    workflow.gitFlow = "trunk-based";
    found = true;
  } else if (/git.?flow/i.test(text)) {
    workflow.gitFlow = "git-flow";
    found = true;
  }

  // Test-first detection
  if (/test.?first|tdd|先写测试/i.test(text)) {
    workflow.testFirst = true;
    found = true;
  }

  return found ? workflow : null;
}

// ============================================================================
// Correction Extraction
// ============================================================================

const CORRECTION_PATTERNS = [
  /不要(.{2,40})/,
  /别(.{2,40})/,
  /以后(.{2,40})/,
  /记住(.{2,40})/,
  /don'?t\s+(.{2,60})/i,
  /please\s+(always|never)\s+(.{2,60})/i,
  /stop\s+(.{2,40})/i,
  /always\s+(.{2,60})/i,
  /never\s+(.{2,60})/i,
  /remember\s+to\s+(.{2,60})/i,
];

function extractCorrections(
  userTexts: string[],
): Array<{ pattern: string; learned: string; count: number }> {
  const corrections: Array<{ pattern: string; learned: string; count: number }> = [];
  const today = new Date().toISOString().split("T")[0];

  for (const text of userTexts) {
    for (const regex of CORRECTION_PATTERNS) {
      const match = regex.exec(text);
      if (match) {
        const captured = (match[2] ?? match[1]).trim();
        // Skip if too short or too long
        if (captured.length < 3 || captured.length > 80) continue;
        corrections.push({ pattern: captured, learned: today, count: 1 });
      }
    }
  }

  return corrections;
}
