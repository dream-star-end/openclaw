import { describe, expect, it } from "vitest";
import { hasUnbackedReminderCommitment } from "./agent-runner.js";

describe("hasUnbackedReminderCommitment", () => {
  describe("English patterns", () => {
    it("detects 'I'll remind you'", () => {
      expect(hasUnbackedReminderCommitment("Sure, I'll remind you about this later.")).toBe(true);
    });

    it("detects 'I will follow up'", () => {
      expect(hasUnbackedReminderCommitment("I will follow up on this in an hour.")).toBe(true);
    });

    it("detects 'I'll set a reminder'", () => {
      expect(hasUnbackedReminderCommitment("I'll set a reminder for you.")).toBe(true);
    });

    it("does not trigger on plain text", () => {
      expect(hasUnbackedReminderCommitment("The server is running fine.")).toBe(false);
    });
  });

  describe("Chinese patterns", () => {
    it("detects '我会定期汇报'", () => {
      expect(hasUnbackedReminderCommitment("好的，我会定期汇报服务器状态。")).toBe(true);
    });

    it("detects '我将每30分钟检查'", () => {
      expect(hasUnbackedReminderCommitment("我将每30分钟检查一下系统状态。")).toBe(true);
    });

    it("detects '我来定时反馈'", () => {
      expect(hasUnbackedReminderCommitment("我来定时反馈进度给你。")).toBe(true);
    });

    it("detects '每隔2小时给你汇报'", () => {
      expect(hasUnbackedReminderCommitment("每隔2小时给你汇报一下最新情况。")).toBe(true);
    });

    it("detects '每30分钟向你更新'", () => {
      expect(hasUnbackedReminderCommitment("每30分钟向你更新一次进展。")).toBe(true);
    });

    it("detects '我会持续监控'", () => {
      expect(hasUnbackedReminderCommitment("我会持续监控这个服务的状态。")).toBe(true);
    });

    it("detects '我将一直跟踪'", () => {
      expect(hasUnbackedReminderCommitment("我将一直跟踪这个问题直到解决。")).toBe(true);
    });

    it("detects '让我不断观察'", () => {
      expect(hasUnbackedReminderCommitment("让我不断观察一下日志变化。")).toBe(true);
    });

    it("detects '我会每隔1天提醒'", () => {
      expect(hasUnbackedReminderCommitment("我会每隔1天提醒你查看报告。")).toBe(true);
    });

    it("does not trigger on plain Chinese text", () => {
      expect(hasUnbackedReminderCommitment("服务器运行正常，没有异常。")).toBe(false);
    });

    it("does not trigger on unrelated '定期' usage", () => {
      expect(hasUnbackedReminderCommitment("这个任务需要定期维护。")).toBe(false);
    });
  });

  describe("edge cases", () => {
    it("returns false for empty string", () => {
      expect(hasUnbackedReminderCommitment("")).toBe(false);
    });

    it("returns false when text already contains the disclaimer", () => {
      const text =
        "我会每30分钟检查一下。\n\n" +
        "Note: I did not schedule a reminder in this turn, so this will not trigger automatically. " +
        "Use the cron tool to create a scheduled task if periodic feedback is needed.\n" +
        "注意：本轮未创建定时任务，上述承诺不会自动触发。如需定期反馈，请使用 cron 工具创建调度任务。";
      expect(hasUnbackedReminderCommitment(text)).toBe(false);
    });
  });
});
