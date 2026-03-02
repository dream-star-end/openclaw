import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedbackEntry } from "./feedback.js";
import { FeedbackStore } from "./feedback.js";
import { ProfileStore, createEmptyProfile } from "./profile.js";
import type { UserProfile } from "./profile.js";
import { ReflectionEngine } from "./reflection.js";

const mockMkdir = vi.fn().mockResolvedValue(undefined);
const mockWriteFile = vi.fn().mockResolvedValue(undefined);

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal();
  const mod = actual as Record<string, unknown>;
  const defaultExport = mod.default as Record<string, unknown>;
  const originalPromises = defaultExport.promises as Record<string, unknown>;
  return {
    ...mod,
    default: {
      ...defaultExport,
      promises: {
        ...originalPromises,
        mkdir: (...args: unknown[]) => mockMkdir(...args),
        writeFile: (...args: unknown[]) => mockWriteFile(...args),
      },
    },
  };
});

function makeMockProfileStore(initial: UserProfile): ProfileStore {
  let profile = { ...initial };
  const store = Object.create(ProfileStore.prototype) as ProfileStore;
  store.load = vi.fn().mockImplementation(async () => ({ ...profile }));
  store.mergeUpdate = vi.fn().mockImplementation(async (update: Partial<UserProfile>) => {
    if (update.corrections) {
      profile = { ...profile, corrections: update.corrections };
    }
  });
  return store;
}

function makeMockFeedbackStore(feedback: FeedbackEntry[]): FeedbackStore {
  const store = Object.create(FeedbackStore.prototype) as FeedbackStore;
  store.count = vi.fn().mockResolvedValue(feedback.length) as unknown as FeedbackStore["count"];
  store.readAll = vi.fn().mockResolvedValue([...feedback]) as unknown as FeedbackStore["readAll"];
  return store;
}

describe("ReflectionEngine", () => {
  let workspaceDir: string;

  beforeEach(async () => {
    workspaceDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ue-reflection-"));
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await fs.promises.rm(workspaceDir, { recursive: true, force: true });
  });

  describe("shouldReflect", () => {
    it("returns false when count < threshold", async () => {
      const feedbackStore = makeMockFeedbackStore([]);
      (feedbackStore.count as ReturnType<typeof vi.fn>).mockResolvedValue(3);
      const engine = new ReflectionEngine(
        makeMockProfileStore(createEmptyProfile()),
        feedbackStore,
        workspaceDir,
      );
      expect(await engine.shouldReflect(5)).toBe(false);
    });

    it("returns true when count >= threshold", async () => {
      const feedbackStore = makeMockFeedbackStore([]);
      (feedbackStore.count as ReturnType<typeof vi.fn>).mockResolvedValue(5);
      const engine = new ReflectionEngine(
        makeMockProfileStore(createEmptyProfile()),
        feedbackStore,
        workspaceDir,
      );
      expect(await engine.shouldReflect(5)).toBe(true);
    });
  });

  describe("reflect", () => {
    it("returns rulesUpdated false and correctionsAdded 0 with empty feedback", async () => {
      const feedbackStore = makeMockFeedbackStore([]);
      const engine = new ReflectionEngine(
        makeMockProfileStore(createEmptyProfile()),
        feedbackStore,
        workspaceDir,
      );
      const result = await engine.reflect();
      expect(result).toEqual({ rulesUpdated: false, correctionsAdded: 0 });
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it("extracts corrections from negative feedback (patterns appearing 2+ times)", async () => {
      const feedback: FeedbackEntry[] = [
        {
          timestamp: "2026-03-01T10:00:00Z",
          type: "negative",
          source: "implicit",
          userMessage: "no comments please",
          reason: "prefer minimal comments",
        },
        {
          timestamp: "2026-03-01T11:00:00Z",
          type: "negative",
          source: "implicit",
          userMessage: "again",
          reason: "prefer minimal comments",
        },
      ];
      const profileStore = makeMockProfileStore(createEmptyProfile());
      const feedbackStore = makeMockFeedbackStore(feedback);
      const engine = new ReflectionEngine(profileStore, feedbackStore, workspaceDir);
      const result = await engine.reflect();
      expect(result.correctionsAdded).toBe(1);
      expect(profileStore.mergeUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          corrections: expect.arrayContaining([
            expect.objectContaining({
              pattern: "prefer minimal comments",
              count: 2,
            }),
          ]),
        }),
      );
    });

    it("generates rules file with correct content", async () => {
      const profile = createEmptyProfile();
      profile.style = { language: "zh-CN", formality: "casual" };
      profile.domain = { techStack: ["TypeScript"], expertise: ["frontend"] };
      profile.workflow = { gitFlow: "trunk-based", testFirst: true };
      profile.corrections = [];
      const feedback: FeedbackEntry[] = [
        {
          timestamp: "2026-03-01T10:00:00Z",
          type: "negative",
          source: "implicit",
          userMessage: "no comments",
          reason: "no comments",
        },
        {
          timestamp: "2026-03-01T11:00:00Z",
          type: "negative",
          source: "implicit",
          userMessage: "no comments",
          reason: "no comments",
        },
      ];
      const profileStore = makeMockProfileStore(profile);
      const feedbackStore = makeMockFeedbackStore(feedback);
      const engine = new ReflectionEngine(profileStore, feedbackStore, workspaceDir);
      await engine.reflect();
      expect(mockWriteFile).toHaveBeenCalledWith(
        expect.stringContaining("learned-rules.md"),
        expect.stringContaining("# Learned Rules"),
        "utf-8",
      );
      const written = (mockWriteFile as ReturnType<typeof vi.fn>).mock.calls[0][1];
      expect(written).toContain("## Communication Style");
      expect(written).toContain("Respond in zh-CN");
      expect(written).toContain("## Domain Context");
      expect(written).toContain("TypeScript");
      expect(written).toContain("## Workflow Preferences");
      expect(written).toContain("trunk-based");
      expect(written).toContain("## Corrections (from user feedback)");
    });

    it("ignores single-occurrence patterns", async () => {
      const feedback: FeedbackEntry[] = [
        {
          timestamp: "2026-03-01T10:00:00Z",
          type: "negative",
          source: "implicit",
          userMessage: "only once pattern",
          reason: "only once pattern",
        },
      ];
      const profileStore = makeMockProfileStore(createEmptyProfile());
      const feedbackStore = makeMockFeedbackStore(feedback);
      const engine = new ReflectionEngine(profileStore, feedbackStore, workspaceDir);
      const result = await engine.reflect();
      expect(result.correctionsAdded).toBe(0);
      expect(profileStore.mergeUpdate).not.toHaveBeenCalled();
    });
  });

  describe("getRulesPath", () => {
    it("returns correct path", () => {
      const engine = new ReflectionEngine(
        makeMockProfileStore(createEmptyProfile()),
        makeMockFeedbackStore([]),
        workspaceDir,
      );
      const rulesPath = engine.getRulesPath();
      expect(rulesPath).toBe(path.join(workspaceDir, "learned-rules.md"));
    });
  });
});
