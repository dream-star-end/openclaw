import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  budgetExceededMessage,
  checkBudget,
  getDailySummary,
  increaseDailyLimit,
  recordCost,
} from "./media-cost-tracker.js";

const store = new Map<string, string>();

vi.mock("node:fs", () => {
  return {
    readFileSync: (p: string, _encoding?: string) => {
      const content = store.get(p);
      if (content === undefined) {
        throw new Error("ENOENT");
      }
      return content;
    },
    writeFileSync: (p: string, data: string) => {
      store.set(p, data);
    },
    existsSync: () => false,
    mkdirSync: () => {},
  };
});

const COST_FILE = path.join(process.env.HOME ?? "/tmp", ".openclaw", "media-costs.json");

function seedData(data: object): void {
  store.set(COST_FILE, JSON.stringify(data, null, 2));
}

function loadStored(): {
  date: string;
  totalCNY: number;
  dailyLimitCNY: number;
  entries: unknown[];
} {
  const raw = store.get(COST_FILE);
  if (!raw) {
    throw new Error("no stored data");
  }
  return JSON.parse(raw);
}

describe("media-cost-tracker", () => {
  beforeEach(() => {
    store.clear();
  });

  afterEach(() => {
    if (vi.isFakeTimers()) {
      vi.useRealTimers();
    }
  });

  const TODAY = "2025-03-02";

  describe("checkBudget", () => {
    it("allows when within budget", () => {
      const r = checkBudget(2);
      expect(r.allowed).toBe(true);
      expect(r.currentCNY).toBe(0);
      expect(r.limitCNY).toBe(5);
      expect(r.remainingCNY).toBe(5);
    });

    it("allows when at limit", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
      seedData({ date: TODAY, totalCNY: 5, dailyLimitCNY: 5, entries: [] });
      const r = checkBudget(0);
      expect(r.allowed).toBe(true);
      expect(r.currentCNY).toBe(5);
      expect(r.remainingCNY).toBe(0);
    });

    it("disallows when over budget", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
      seedData({ date: TODAY, totalCNY: 4, dailyLimitCNY: 5, entries: [] });
      const r = checkBudget(2);
      expect(r.allowed).toBe(false);
      expect(r.currentCNY).toBe(4);
      expect(r.limitCNY).toBe(5);
      expect(r.remainingCNY).toBe(1);
    });
  });

  describe("recordCost", () => {
    it("records correctly", () => {
      recordCost("image-gen", "dall-e-3", 0.5);
      const d = loadStored();
      expect(d.totalCNY).toBe(0.5);
      expect(d.entries).toHaveLength(1);
      expect((d.entries[0] as { tool: string; model: string; costCNY: number }).tool).toBe(
        "image-gen",
      );
      expect((d.entries[0] as { tool: string; model: string; costCNY: number }).model).toBe(
        "dall-e-3",
      );
      expect((d.entries[0] as { tool: string; model: string; costCNY: number }).costCNY).toBe(0.5);
    });

    it("accumulates costs", () => {
      recordCost("image-gen", "a", 1.1);
      recordCost("video-gen", "b", 0.9);
      const d = loadStored();
      expect(d.totalCNY).toBe(2);
    });
  });

  describe("increaseDailyLimit", () => {
    it("increases the limit", () => {
      const r = increaseDailyLimit(10);
      expect(r.newLimitCNY).toBe(15);
      const d = loadStored();
      expect(d.dailyLimitCNY).toBe(15);
    });

    it("adds to existing limit", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
      seedData({ date: TODAY, totalCNY: 0, dailyLimitCNY: 5, entries: [] });
      const r = increaseDailyLimit(3);
      expect(r.newLimitCNY).toBe(8);
      expect(loadStored().dailyLimitCNY).toBe(8);
    });
  });

  describe("getDailySummary", () => {
    it("returns correct summary", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
      seedData({
        date: TODAY,
        totalCNY: 2.5,
        dailyLimitCNY: 5,
        entries: [{ tool: "x", model: "m", costCNY: 2.5, ts: 1 }],
      });

      const s = getDailySummary();
      expect(s.date).toBe(TODAY);
      expect(s.totalCNY).toBe(2.5);
      expect(s.limitCNY).toBe(5);
      expect(s.remainingCNY).toBe(2.5);
      expect(s.entryCount).toBe(1);
    });
  });

  describe("budgetExceededMessage", () => {
    it("formats correctly", () => {
      const budget = {
        allowed: false,
        currentCNY: 4,
        limitCNY: 5,
        remainingCNY: 1,
      };
      const msg = budgetExceededMessage("image-gen", 2, budget);
      expect(msg).toContain("每日媒体预算不足");
      expect(msg).toContain("image-gen");
      expect(msg).toContain("2.00 CNY");
      expect(msg).toContain("4.00");
      expect(msg).toContain("5.00");
      expect(msg).toContain("1.00");
      expect(msg).toContain("增加X元");
    });
  });

  describe("daily reset", () => {
    it("resets on new day", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
      recordCost("image-gen", "m", 3);
      expect(getDailySummary().totalCNY).toBe(3);
      expect(getDailySummary().entryCount).toBe(1);

      vi.setSystemTime(new Date("2025-03-03T12:00:00Z"));
      const s = getDailySummary();
      expect(s.totalCNY).toBe(0);
      expect(s.entryCount).toBe(0);
      expect(s.date).toBe("2025-03-03");
    });
  });
});
