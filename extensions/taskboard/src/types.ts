import { randomUUID } from "node:crypto";

export type TaskPriority = "low" | "medium" | "high" | "urgent";

export type TaskStatus =
  | "pending"
  | "assigned"
  | "in_progress"
  | "review"
  | "done"
  | "blocked"
  | "cancelled";

export type TaskType = "content-ops" | "side-business" | "open-source" | "other";

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  "content-ops": "Content Ops / 自媒体运营",
  "side-business": "Side Business / 副业探索",
  "open-source": "Open Source / 开源开发",
  other: "Other / 其他",
};

export const VALID_TASK_TYPES: TaskType[] = [
  "content-ops",
  "side-business",
  "open-source",
  "other",
];
export const VALID_PRIORITIES: TaskPriority[] = ["low", "medium", "high", "urgent"];

export type AgentId = string;

export type TaskHistoryEntry = {
  timestamp: string;
  action: string;
  by: string;
  note?: string;
};

export type Task = {
  id: string;
  title: string;
  description: string;
  type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  assignee?: AgentId;
  parentTaskId?: string;
  dependencies: string[];
  deadline?: string;
  progress: number;
  history: TaskHistoryEntry[];
  deliverables: string[];
  retryCount: number;
  maxRetries: number;
  errorLog: string[];
  lastReportedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export function createTask(params: {
  title: string;
  description?: string;
  type?: TaskType;
  priority?: TaskPriority;
  assignee?: AgentId;
  parentTaskId?: string;
  deadline?: string;
}): Task {
  const now = new Date().toISOString();
  return {
    id: `task-${randomUUID()}`,
    title: params.title,
    description: params.description ?? "",
    type: params.type ?? "other",
    status: "pending",
    priority: params.priority ?? "medium",
    assignee: params.assignee,
    parentTaskId: params.parentTaskId,
    dependencies: [],
    deadline: params.deadline,
    progress: 0,
    history: [{ timestamp: now, action: "created", by: "system" }],
    deliverables: [],
    retryCount: 0,
    maxRetries: 3,
    errorLog: [],
    createdAt: now,
    updatedAt: now,
  };
}
