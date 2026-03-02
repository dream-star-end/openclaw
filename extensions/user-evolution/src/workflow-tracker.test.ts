import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkflowTracker } from "./workflow-tracker.js";

describe("WorkflowTracker", () => {
  let tmpDir: string;
  let tracker: WorkflowTracker;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ue-workflow-"));
    tracker = new WorkflowTracker(tmpDir);
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it("getLearnedPatterns returns empty when no data", async () => {
    expect(await tracker.getLearnedPatterns()).toEqual([]);
  });

  it("flushSession returns empty for short sessions", async () => {
    tracker.recordToolCall("read_file");
    const patterns = await tracker.flushSession();
    expect(patterns).toEqual([]);
  });

  it("flushSession extracts subsequences from tool calls", async () => {
    tracker.recordToolCall("read_file");
    tracker.recordToolCall("edit_file");
    tracker.recordToolCall("run_tests");
    const patterns = await tracker.flushSession();
    // First flush: count=1, below promotion threshold (3)
    expect(patterns).toEqual([]);
  });

  it("promotes patterns after reaching threshold (3 occurrences)", async () => {
    for (let i = 0; i < 3; i++) {
      tracker.recordToolCall("read_file");
      tracker.recordToolCall("edit_file");
      await tracker.flushSession();
    }
    const learned = await tracker.getLearnedPatterns();
    expect(learned.length).toBeGreaterThan(0);
    const seqs = learned.map((p) => p.sequence.join(" -> "));
    expect(seqs).toContain("read_file -> edit_file");
  });

  it("deduplicates consecutive same-tool calls", async () => {
    tracker.recordToolCall("read_file");
    tracker.recordToolCall("read_file");
    tracker.recordToolCall("edit_file");
    await tracker.flushSession();

    // Should produce [read_file, edit_file], not [read_file, read_file, edit_file]
    const raw = await fs.promises.readFile(path.join(tmpDir, "workflow-patterns.json"), "utf-8");
    const patterns = JSON.parse(raw);
    const hasDoubleRead = patterns.some(
      (p: { sequence: string[] }) =>
        p.sequence.length === 2 && p.sequence[0] === "read_file" && p.sequence[1] === "read_file",
    );
    expect(hasDoubleRead).toBe(false);
  });

  it("ignores internal tools (memory_search, profile_view, etc.)", async () => {
    tracker.recordToolCall("memory_search");
    tracker.recordToolCall("profile_view");
    tracker.recordToolCall("read_file");
    tracker.recordToolCall("edit_file");
    await tracker.flushSession();

    const raw = await fs.promises.readFile(path.join(tmpDir, "workflow-patterns.json"), "utf-8");
    const patterns = JSON.parse(raw);
    const hasMemory = patterns.some((p: { sequence: string[] }) =>
      p.sequence.includes("memory_search"),
    );
    expect(hasMemory).toBe(false);
  });

  it("caps stored patterns at 100", async () => {
    // Generate many unique tool sequences to exceed cap
    for (let i = 0; i < 120; i++) {
      tracker.recordToolCall(`tool_a_${i}`);
      tracker.recordToolCall(`tool_b_${i}`);
      await tracker.flushSession();
    }
    const raw = await fs.promises.readFile(path.join(tmpDir, "workflow-patterns.json"), "utf-8");
    const patterns = JSON.parse(raw);
    expect(patterns.length).toBeLessThanOrEqual(100);
  });

  it("flushSession resets current session", async () => {
    tracker.recordToolCall("read_file");
    tracker.recordToolCall("edit_file");
    await tracker.flushSession();

    // Second flush should be empty (session was reset)
    const patterns = await tracker.flushSession();
    expect(patterns).toEqual([]);
  });
});
