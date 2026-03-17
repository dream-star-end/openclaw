import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommitmentTracker } from "./commitment-tracker.js";

describe("CommitmentTracker", () => {
  let tmpDir: string;
  let tracker: CommitmentTracker;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ue-commit-"));
    tracker = new CommitmentTracker(tmpDir);
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  describe("detectCommitments", () => {
    describe("English scheduling patterns", () => {
      it("detects 'I'll remind you'", () => {
        const matches = tracker.detectCommitments("Sure, I'll remind you about this later.");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("scheduling");
      });

      it("detects 'I will follow up'", () => {
        const matches = tracker.detectCommitments("I will follow up on this in an hour.");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("scheduling");
      });

      it("detects 'I'll set a reminder'", () => {
        const matches = tracker.detectCommitments("I'll set a reminder for you.");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("scheduling");
      });
    });

    describe("English action patterns", () => {
      it("detects 'I'll write an article'", () => {
        const matches = tracker.detectCommitments("I'll write an article about this topic.");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("action");
      });

      it("detects 'let me search'", () => {
        const matches = tracker.detectCommitments("Let me search for that information.");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("action");
      });
    });

    describe("English delivery patterns", () => {
      it("detects 'I'll get back to you'", () => {
        const matches = tracker.detectCommitments("I'll get back to you with the results.");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("delivery");
      });

      it("detects 'I will let you know'", () => {
        const matches = tracker.detectCommitments("I will let you know when it's done.");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("delivery");
      });
    });

    describe("Chinese scheduling patterns", () => {
      it("detects '我会定期汇报'", () => {
        const matches = tracker.detectCommitments("好的，我会定期汇报服务器状态。");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("scheduling");
      });

      it("detects '我将每30分钟检查'", () => {
        const matches = tracker.detectCommitments("我将每30分钟检查一下系统状态。");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("scheduling");
      });

      it("detects '每隔2小时给你汇报'", () => {
        const matches = tracker.detectCommitments("每隔2小时给你汇报一下最新情况。");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("scheduling");
      });

      it("detects '我会持续监控'", () => {
        const matches = tracker.detectCommitments("我会持续监控这个服务的状态。");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("scheduling");
      });

      it("detects '我将一直跟踪'", () => {
        const matches = tracker.detectCommitments("我将一直跟踪这个问题直到解决。");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("scheduling");
      });
    });

    describe("Chinese action patterns", () => {
      it("detects '我来写一篇文章'", () => {
        const matches = tracker.detectCommitments("好的，我来写一篇关于AI的文章。");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("action");
      });

      it("detects '我马上搜索'", () => {
        const matches = tracker.detectCommitments("我马上搜索相关资料。");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("action");
      });
    });

    describe("Chinese delivery patterns", () => {
      it("detects '我会告诉你'", () => {
        const matches = tracker.detectCommitments("我会告诉你最新的进展。");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("delivery");
      });

      it("detects '稍后给你'", () => {
        const matches = tracker.detectCommitments("稍后给你发结果。");
        expect(matches.length).toBeGreaterThan(0);
        expect(matches[0].category).toBe("delivery");
      });
    });

    it("returns empty for plain text", () => {
      expect(tracker.detectCommitments("服务器运行正常。")).toEqual([]);
    });
  });

  describe("turn state management", () => {
    it("starts with cronAdded = false", () => {
      expect(tracker.hasCronAdd()).toBe(false);
    });

    it("markCronAdded sets flag", () => {
      tracker.markCronAdded();
      expect(tracker.hasCronAdd()).toBe(true);
    });

    it("resetTurn clears flag and tool calls", () => {
      tracker.markCronAdded();
      tracker.recordToolCall("fs.write");
      tracker.resetTurn();
      expect(tracker.hasCronAdd()).toBe(false);
      expect(tracker.getToolCalls()).toEqual([]);
    });
  });

  describe("tool call tracking", () => {
    it("records tool calls", () => {
      tracker.recordToolCall("fs.write");
      tracker.recordToolCall("web.search");
      expect(tracker.getToolCalls()).toEqual(["fs.write", "web.search"]);
    });

    it("isCommitmentBacked returns true for scheduling + cron.add", () => {
      tracker.markCronAdded();
      const commitment = { text: "I'll remind you", category: "scheduling" as const };
      expect(tracker.isCommitmentBacked(commitment)).toBe(true);
    });

    it("isCommitmentBacked returns false for scheduling without cron.add", () => {
      const commitment = { text: "I'll remind you", category: "scheduling" as const };
      expect(tracker.isCommitmentBacked(commitment)).toBe(false);
    });

    it("isCommitmentBacked returns true for action with matching tool", () => {
      tracker.recordToolCall("fs.write");
      const commitment = { text: "我来写一篇文章", category: "action" as const };
      expect(tracker.isCommitmentBacked(commitment)).toBe(true);
    });

    it("isCommitmentBacked returns true for action with any tool call", () => {
      tracker.recordToolCall("some.tool");
      const commitment = { text: "I'll analyze the data", category: "action" as const };
      expect(tracker.isCommitmentBacked(commitment)).toBe(true);
    });

    it("isCommitmentBacked returns false for action without any tools", () => {
      const commitment = { text: "I'll analyze the data", category: "action" as const };
      expect(tracker.isCommitmentBacked(commitment)).toBe(false);
    });
  });

  describe("persistence", () => {
    it("readAll returns empty when no file", async () => {
      expect(await tracker.readAll()).toEqual([]);
    });

    it("countUnbacked returns 0 when empty", async () => {
      expect(await tracker.countUnbacked()).toBe(0);
    });

    it("recordUnbacked persists and readAll retrieves", async () => {
      await tracker.recordUnbacked({
        timestamp: "2026-03-01T10:00:00Z",
        commitment: "我会每30分钟检查",
        category: "scheduling",
        cronAdded: false,
        toolBacked: false,
        agentId: "test-agent",
      });
      const all = await tracker.readAll();
      expect(all).toHaveLength(1);
      expect(all[0].commitment).toBe("我会每30分钟检查");
      expect(all[0].cronAdded).toBe(false);
      expect(all[0].category).toBe("scheduling");
    });

    it("countUnbacked counts only unbacked entries", async () => {
      await tracker.recordUnbacked({
        timestamp: "2026-03-01T10:00:00Z",
        commitment: "我会定期汇报",
        category: "scheduling",
        cronAdded: false,
        toolBacked: false,
      });
      await tracker.recordUnbacked({
        timestamp: "2026-03-01T11:00:00Z",
        commitment: "I'll remind you",
        category: "scheduling",
        cronAdded: true,
        toolBacked: false,
      });
      expect(await tracker.countUnbacked()).toBe(1);
    });

    it("readUnbackedSince filters by time", async () => {
      await tracker.recordUnbacked({
        timestamp: "2026-03-01T10:00:00Z",
        commitment: "old",
        category: "action",
        cronAdded: false,
        toolBacked: false,
      });
      await tracker.recordUnbacked({
        timestamp: "2026-03-12T10:00:00Z",
        commitment: "recent",
        category: "action",
        cronAdded: false,
        toolBacked: false,
      });
      const since = new Date("2026-03-10T00:00:00Z").getTime();
      const recent = await tracker.readUnbackedSince(since);
      expect(recent).toHaveLength(1);
      expect(recent[0].commitment).toBe("recent");
    });

    it("handles malformed JSONL lines gracefully", async () => {
      const dataDir = path.join(tmpDir, ".openclaw-evolution");
      await fs.promises.mkdir(dataDir, { recursive: true });
      const logPath = path.join(dataDir, "commitment-log.jsonl");
      await fs.promises.writeFile(
        logPath,
        '{"timestamp":"t","commitment":"c","category":"scheduling","cronAdded":false,"toolBacked":false}\nBAD_LINE\n{"timestamp":"t2","commitment":"c2","category":"action","cronAdded":true,"toolBacked":false}\n',
      );
      const all = await tracker.readAll();
      expect(all).toHaveLength(2);
    });
  });
});
