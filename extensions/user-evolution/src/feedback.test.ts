import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FeedbackStore, detectImplicitFeedback } from "./feedback.js";

describe("detectImplicitFeedback", () => {
  describe("negative patterns", () => {
    it.each([
      "不是这样的",
      "不对，你搞错了",
      "错了，再看看",
      "不是我要的结果",
      "我说的是另一个文件",
      "你理解错了我的意思",
      "别这样做",
      "不要这样改",
      "重新来一次",
      "再试一次",
      "No, that's not right",
      "You're wrong about that",
      "That's incorrect",
      "I said to use the other file",
      "Don't do that",
      "try again please",
      "Not what I wanted",
      "Please stop doing that",
    ])("detects negative: %s", (msg) => {
      const result = detectImplicitFeedback(msg);
      expect(result).not.toBeNull();
      expect(result!.type).toBe("negative");
    });
  });

  describe("positive patterns", () => {
    it.each([
      "太好了！",
      "很好，就是这样",
      "完美",
      "不错的实现",
      "就是这样的",
      "对的",
      "正确",
      "非常好",
      "做得好",
      "Perfect!",
      "Great job!",
      "Exactly what I wanted",
      "That's correct",
      "Well done",
      "Nice work!",
      "Love it",
      "Awesome!",
    ])("detects positive: %s", (msg) => {
      const result = detectImplicitFeedback(msg);
      expect(result).not.toBeNull();
      expect(result!.type).toBe("positive");
    });
  });

  describe("edge cases", () => {
    it("returns null for neutral text", () => {
      expect(detectImplicitFeedback("请帮我看看这段代码")).toBeNull();
    });

    it("returns null for too-short input", () => {
      expect(detectImplicitFeedback("a")).toBeNull();
    });

    it("returns null for too-long input (>500 chars)", () => {
      expect(detectImplicitFeedback("x".repeat(501))).toBeNull();
    });

    it("returns null for empty string", () => {
      expect(detectImplicitFeedback("")).toBeNull();
    });
  });
});

describe("FeedbackStore", () => {
  let tmpDir: string;
  let store: FeedbackStore;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ue-feedback-"));
    store = new FeedbackStore(tmpDir);
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it("readAll returns empty array when no file exists", async () => {
    expect(await store.readAll()).toEqual([]);
  });

  it("count returns 0 when empty", async () => {
    expect(await store.count()).toBe(0);
  });

  it("append and readAll round-trips", async () => {
    const entry = {
      timestamp: "2026-03-01T10:00:00Z",
      type: "positive" as const,
      source: "explicit" as const,
      userMessage: "great job",
    };
    await store.append(entry);
    const all = await store.readAll();
    expect(all).toHaveLength(1);
    expect(all[0].type).toBe("positive");
    expect(all[0].userMessage).toBe("great job");
  });

  it("append multiple entries", async () => {
    await store.append({
      timestamp: "2026-03-01T10:00:00Z",
      type: "positive",
      source: "implicit",
      userMessage: "太好了",
    });
    await store.append({
      timestamp: "2026-03-01T11:00:00Z",
      type: "negative",
      source: "implicit",
      userMessage: "不对",
    });
    expect(await store.count()).toBe(2);
  });

  it("readRecent returns the last N entries", async () => {
    for (let i = 0; i < 5; i++) {
      await store.append({
        timestamp: `2026-03-01T${10 + i}:00:00Z`,
        type: "positive",
        source: "implicit",
        userMessage: `msg-${i}`,
      });
    }
    const recent = await store.readRecent(2);
    expect(recent).toHaveLength(2);
    expect(recent[0].userMessage).toBe("msg-3");
    expect(recent[1].userMessage).toBe("msg-4");
  });
});
