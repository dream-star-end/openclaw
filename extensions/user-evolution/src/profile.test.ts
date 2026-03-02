import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProfileStore, createEmptyProfile, profileToSummary } from "./profile.js";

describe("createEmptyProfile", () => {
  it("returns a profile with version 1", () => {
    const p = createEmptyProfile();
    expect(p.version).toBe(1);
    expect(p.corrections).toEqual([]);
    expect(p.style).toEqual({});
    expect(p.domain).toEqual({});
    expect(p.workflow).toEqual({});
  });
});

describe("ProfileStore", () => {
  let tmpDir: string;
  let store: ProfileStore;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ue-profile-"));
    store = new ProfileStore(tmpDir);
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it("load returns empty profile when file doesn't exist", async () => {
    const p = await store.load();
    expect(p.version).toBe(1);
    expect(p.corrections).toEqual([]);
  });

  it("save and load round-trips", async () => {
    const p = createEmptyProfile();
    p.style.language = "zh-CN";
    p.domain.techStack = ["TypeScript"];
    await store.save(p);

    const store2 = new ProfileStore(tmpDir);
    const loaded = await store2.load();
    expect(loaded.style.language).toBe("zh-CN");
    expect(loaded.domain.techStack).toEqual(["TypeScript"]);
  });

  it("mergeUpdate merges style fields", async () => {
    await store.mergeUpdate({ style: { language: "zh-CN" } });
    const updated = await store.mergeUpdate({ style: { formality: "casual" } });
    expect(updated.style.language).toBe("zh-CN");
    expect(updated.style.formality).toBe("casual");
  });

  it("mergeUpdate deduplicates tech stack", async () => {
    await store.mergeUpdate({ domain: { techStack: ["React", "TypeScript"] } });
    const updated = await store.mergeUpdate({
      domain: { techStack: ["React", "Node.js"] },
    });
    expect(updated.domain.techStack).toEqual(["React", "TypeScript", "Node.js"]);
  });

  it("mergeUpdate increments correction count", async () => {
    await store.mergeUpdate({
      corrections: [{ pattern: "no comments", learned: "2026-01-01", count: 1 }],
    });
    const updated = await store.mergeUpdate({
      corrections: [{ pattern: "no comments", learned: "2026-01-02", count: 1 }],
    });
    expect(updated.corrections).toHaveLength(1);
    expect(updated.corrections[0].count).toBe(2);
    expect(updated.corrections[0].learned).toBe("2026-01-02");
  });

  it("mergeUpdate merges projects by name (case-insensitive)", async () => {
    await store.mergeUpdate({
      domain: { projects: [{ name: "OpenClaw", role: "contributor" }] },
    });
    const updated = await store.mergeUpdate({
      domain: { projects: [{ name: "openclaw", role: "maintainer" }] },
    });
    expect(updated.domain.projects).toHaveLength(1);
    expect(updated.domain.projects![0].role).toBe("maintainer");
  });

  it("mergeUpdate deduplicates workflow tools and patterns", async () => {
    await store.mergeUpdate({
      workflow: { preferredTools: ["pnpm", "vitest"], commonPatterns: ["a -> b"] },
    });
    const updated = await store.mergeUpdate({
      workflow: { preferredTools: ["pnpm", "bun"], commonPatterns: ["a -> b", "c -> d"] },
    });
    expect(updated.workflow.preferredTools).toEqual(["pnpm", "vitest", "bun"]);
    expect(updated.workflow.commonPatterns).toEqual(["a -> b", "c -> d"]);
  });

  it("mergeUpdate merges codeStyle deeply", async () => {
    await store.mergeUpdate({ style: { codeStyle: { naming: "camelCase" } } });
    const updated = await store.mergeUpdate({
      style: { codeStyle: { comments: "minimal" } },
    });
    expect(updated.style.codeStyle?.naming).toBe("camelCase");
    expect(updated.style.codeStyle?.comments).toBe("minimal");
  });

  it("mergeUpdate increments version", async () => {
    const u1 = await store.mergeUpdate({ style: { language: "en" } });
    expect(u1.version).toBe(2);
    const u2 = await store.mergeUpdate({ style: { language: "zh-CN" } });
    expect(u2.version).toBe(3);
  });

  it("reset returns a fresh profile", async () => {
    await store.mergeUpdate({ style: { language: "zh-CN" } });
    const fresh = await store.reset();
    expect(fresh.version).toBe(1);
    expect(fresh.style).toEqual({});
  });
});

describe("profileToSummary", () => {
  it("returns empty string for empty profile", () => {
    const p = createEmptyProfile();
    expect(profileToSummary(p)).toBe("");
  });

  it("includes style section", () => {
    const p = createEmptyProfile();
    p.style.language = "zh-CN";
    p.style.formality = "casual";
    const summary = profileToSummary(p);
    expect(summary).toContain("Language: zh-CN");
    expect(summary).toContain("Tone: casual");
  });

  it("includes domain section", () => {
    const p = createEmptyProfile();
    p.domain.techStack = ["TypeScript", "React"];
    p.domain.expertise = ["fullstack"];
    const summary = profileToSummary(p);
    expect(summary).toContain("TypeScript, React");
    expect(summary).toContain("fullstack");
  });

  it("includes workflow section", () => {
    const p = createEmptyProfile();
    p.workflow.gitFlow = "trunk-based";
    p.workflow.preferredTools = ["pnpm", "vitest"];
    const summary = profileToSummary(p);
    expect(summary).toContain("trunk-based");
    expect(summary).toContain("pnpm, vitest");
  });

  it("includes corrections sorted by count", () => {
    const p = createEmptyProfile();
    p.corrections = [
      { pattern: "no comments", learned: "2026-01-01", count: 5 },
      { pattern: "use strict types", learned: "2026-01-02", count: 2 },
    ];
    const summary = profileToSummary(p);
    expect(summary).toContain("no comments (x5)");
    expect(summary).toContain("use strict types (x2)");
    const idx1 = summary.indexOf("no comments");
    const idx2 = summary.indexOf("use strict types");
    expect(idx1).toBeLessThan(idx2);
  });

  it("includes project roles in summary", () => {
    const p = createEmptyProfile();
    p.domain.projects = [{ name: "openclaw", role: "maintainer" }];
    const summary = profileToSummary(p);
    expect(summary).toContain("openclaw (maintainer)");
  });
});
