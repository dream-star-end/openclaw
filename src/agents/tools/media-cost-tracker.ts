import * as fs from "node:fs";
import * as path from "node:path";

const COST_FILE = path.join(process.env.HOME ?? "/tmp", ".openclaw", "media-costs.json");

const DEFAULT_DAILY_LIMIT_CNY = 5;

type CostEntry = {
  tool: string;
  model: string;
  costCNY: number;
  ts: number;
};

type CostData = {
  date: string;
  totalCNY: number;
  dailyLimitCNY: number;
  entries: CostEntry[];
};

function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function loadData(): CostData {
  try {
    const raw = fs.readFileSync(COST_FILE, "utf-8");
    const data = JSON.parse(raw) as CostData;
    if (data.date === todayStr()) {
      return data;
    }
  } catch {
    // File doesn't exist or parse error — start fresh
  }
  return {
    date: todayStr(),
    totalCNY: 0,
    dailyLimitCNY: DEFAULT_DAILY_LIMIT_CNY,
    entries: [],
  };
}

function saveData(data: CostData): void {
  const dir = path.dirname(COST_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(COST_FILE, JSON.stringify(data, null, 2));
}

/** Check if spending `amount` would exceed the daily budget. */
export function checkBudget(amount: number): {
  allowed: boolean;
  currentCNY: number;
  limitCNY: number;
  remainingCNY: number;
} {
  const data = loadData();
  const remaining = data.dailyLimitCNY - data.totalCNY;
  return {
    allowed: amount <= remaining,
    currentCNY: data.totalCNY,
    limitCNY: data.dailyLimitCNY,
    remainingCNY: Math.max(remaining, 0),
  };
}

/** Record a cost after a successful media generation. */
export function recordCost(tool: string, model: string, costCNY: number): void {
  const data = loadData();
  data.totalCNY = Math.round((data.totalCNY + costCNY) * 100) / 100;
  data.entries.push({ tool, model, costCNY, ts: Date.now() });
  saveData(data);
}

/** Increase the daily limit (when user authorizes more spending). */
export function increaseDailyLimit(additionalCNY: number): { newLimitCNY: number } {
  const data = loadData();
  data.dailyLimitCNY = Math.round((data.dailyLimitCNY + additionalCNY) * 100) / 100;
  saveData(data);
  return { newLimitCNY: data.dailyLimitCNY };
}

/** Get today's spending summary. */
export function getDailySummary(): {
  date: string;
  totalCNY: number;
  limitCNY: number;
  remainingCNY: number;
  entryCount: number;
} {
  const data = loadData();
  return {
    date: data.date,
    totalCNY: data.totalCNY,
    limitCNY: data.dailyLimitCNY,
    remainingCNY: Math.max(data.dailyLimitCNY - data.totalCNY, 0),
    entryCount: data.entries.length,
  };
}

/** Format a budget-exceeded message for the agent to relay to the user. */
export function budgetExceededMessage(
  toolName: string,
  estimatedCost: number,
  budget: ReturnType<typeof checkBudget>,
): string {
  return [
    `⚠️ 每日媒体预算不足`,
    `本次 ${toolName} 预计费用：${estimatedCost.toFixed(2)} CNY`,
    `今日已使用：${budget.currentCNY.toFixed(2)} / ${budget.limitCNY.toFixed(2)} CNY`,
    `剩余额度：${budget.remainingCNY.toFixed(2)} CNY`,
    "",
    `请问是否增加今日配额？回复"增加X元"来提升额度（如"增加10元"）。`,
  ].join("\n");
}
