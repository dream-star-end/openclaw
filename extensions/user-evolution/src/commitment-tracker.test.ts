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
    describe("English patterns", () => {
      it("detects 'I'll remind you'", () => {
        const matches = tracker.detectCommitments("Sure, I'll remind you about this later.");
        expect(matches.length).toBeGreaterThan(0);
      });

      it("detects 'I will follow up'", () => {
        const matches = tracker.detectCommitments("I will follow up on this in an hour.");
        expect(matches.length).toBeGreaterThan(0);
      });

      it("detects 'I'll set a reminder'", () => {
        const matches = tracker.detectCommitments("I'll set a reminder for you.");
        expect(matches.length).toBeGreaterThan(0);
      });
    });

    describe("Chinese patterns", () => {
      it("detects '我会定期汇报'", () => {
        const matches = tracker.detectCommitments("好的，我会定期汇报服务器状态。");
        expect(matches.length).toBeGreaterThan(0);
      });

      it("detects '我将每30分钟检查'", () => {
        const matches = tracker.detectCommitments("我将每30分钟检查一下系统状态。");
        expect(matches.length).toBeGreaterThan(0);
      });

      it("detects '每隔2小时给你汇报'", () => {
        const matches = tracker.detectCommitments("每隔2小时给你汇报一下最新情况。");
        expect(matches.length).toBeGreaterThan(0);
      });

      it("detects '我会持续监控'", () => {
        const matches = tracker.detectCommitments("我会持续监控这个服务的状态。");
        expect(matches.length).toBeGreaterThan(0);
      });

      it("detects '我将一直跟踪'", () => {
        const matches = tracker.detectCommitments("我将一直跟踪这个问题直到解决。");
        expect(matches.length).toBeGreaterThan(0);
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

    it("resetTurn clears flag", () => {
      tracker.markCronAdded();
      tracker.resetTurn();
      expect(tracker.hasCronAdd()).toBe(false);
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
        cronAdded: false,
        agentId: "test-agent",
      });
      const all = await tracker.readAll();
      expect(all).toHaveLength(1);
      expect(all[0].commitment).toBe("我会每30分钟检查");
      expect(all[0].cronAdded).toBe(false);
    });

    it("countUnbacked counts only cronAdded=false", async () => {
      await tracker.recordUnbacked({
        timestamp: "2026-03-01T10:00:00Z",
        commitment: "我会定期汇报",
        cronAdded: false,
      });
      await tracker.recordUnbacked({
        timestamp: "2026-03-01T11:00:00Z",
        commitment: "I'll remind you",
        cronAdded: true,
      });
      expect(await tracker.countUnbacked()).toBe(1);
    });

    it("handles malformed JSONL lines gracefully", async () => {
      const dataDir = path.join(tmpDir, ".openclaw-evolution");
      await fs.promises.mkdir(dataDir, { recursive: true });
      const logPath = path.join(dataDir, "commitment-log.jsonl");
      await fs.promises.writeFile(
        logPath,
        '{"timestamp":"t","commitment":"c","cronAdded":false}\nBAD_LINE\n{"timestamp":"t2","commitment":"c2","cronAdded":true}\n',
      );
      const all = await tracker.readAll();
      expect(all).toHaveLength(2);
    });
  });
});
