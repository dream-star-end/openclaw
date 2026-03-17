export type EvolutionConfig = {
  profileExtraction: {
    enabled: boolean;
    minMessages: number;
  };
  feedbackDetection: {
    enabled: boolean;
    maxEntries: number;
  };
  reflection: {
    enabled: boolean;
    minFeedbackCount: number;
  };
  workflowTracking: {
    /** Record tool-call sequences per session */
    enabled: boolean;
    /** Inject learned patterns into the system prompt */
    inject: boolean;
  };
};

const ALLOWED_ROOT_KEYS = [
  "profileExtraction",
  "feedbackDetection",
  "reflection",
  "workflowTracking",
];

export const evolutionConfigSchema = {
  parse(value: unknown): EvolutionConfig {
    const cfg =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

    for (const key of Object.keys(cfg)) {
      if (!ALLOWED_ROOT_KEYS.includes(key)) {
        throw new Error(`user-evolution config: unknown key "${key}"`);
      }
    }

    const pe = (cfg.profileExtraction ?? {}) as Record<string, unknown>;
    const fd = (cfg.feedbackDetection ?? {}) as Record<string, unknown>;
    const rf = (cfg.reflection ?? {}) as Record<string, unknown>;
    const wt = (cfg.workflowTracking ?? {}) as Record<string, unknown>;

    return {
      profileExtraction: {
        enabled: pe.enabled !== false,
        minMessages: typeof pe.minMessages === "number" ? pe.minMessages : 3,
      },
      feedbackDetection: {
        enabled: fd.enabled !== false,
        maxEntries: typeof fd.maxEntries === "number" ? fd.maxEntries : 500,
      },
      reflection: {
        enabled: rf.enabled !== false,
        minFeedbackCount: typeof rf.minFeedbackCount === "number" ? rf.minFeedbackCount : 5,
      },
      workflowTracking: {
        enabled: wt.enabled !== false,
        inject: wt.inject === true,
      },
    };
  },
};
