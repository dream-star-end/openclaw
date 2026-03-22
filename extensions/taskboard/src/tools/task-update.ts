import { Type } from "@sinclair/typebox";
import type { TaskStore } from "../store.js";
import type { Task, TaskStatus } from "../types.js";

const VALID_STATUSES: TaskStatus[] = [
  "pending",
  "assigned",
  "in_progress",
  "review",
  "done",
  "blocked",
  "cancelled",
];

export function createTaskUpdateTool(store: TaskStore) {
  return {
    name: "task_update",
    label: "Update Task",
    description:
      "Update a task's status, progress, assignee, or add notes. When marking as done, automatically resolves blocked dependents.",
    parameters: Type.Object({
      taskId: Type.String({ description: "Task ID to update" }),
      status: Type.Optional(
        Type.String({ description: `New status: ${VALID_STATUSES.join(", ")}` }),
      ),
      progress: Type.Optional(Type.Number({ description: "Progress percentage 0-100" })),
      assignee: Type.Optional(Type.String({ description: "Reassign to agent" })),
      note: Type.Optional(Type.String({ description: "Add a note to task history" })),
      error: Type.Optional(Type.String({ description: "Record an error" })),
    }),

    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const taskId = typeof params.taskId === "string" ? params.taskId : "";
      if (!taskId) throw new Error("taskId is required");

      const existing = await store.get(taskId);
      if (!existing) throw new Error(`Task ${taskId} not found`);

      const updates: Partial<Task> = {};
      const historyEntries: Task["history"] = [];

      if (
        typeof params.status === "string" &&
        VALID_STATUSES.includes(params.status as TaskStatus)
      ) {
        updates.status = params.status as TaskStatus;
        historyEntries.push({
          timestamp: new Date().toISOString(),
          action: `status → ${params.status}`,
          by: (params.assignee as string) ?? existing.assignee ?? "system",
        });
      }

      if (typeof params.progress === "number") {
        const p = Math.max(0, Math.min(100, params.progress));
        updates.progress = p;
        if (p === 100 && !updates.status) {
          updates.status = "done";
          historyEntries.push({
            timestamp: new Date().toISOString(),
            action: "status → done (auto: progress=100)",
            by: "system",
          });
        }
      }

      if (typeof params.assignee === "string") {
        updates.assignee = params.assignee as Task["assignee"];
        historyEntries.push({
          timestamp: new Date().toISOString(),
          action: `assigned → ${params.assignee}`,
          by: "system",
        });
      }

      if (typeof params.note === "string") {
        historyEntries.push({
          timestamp: new Date().toISOString(),
          action: "note",
          by: existing.assignee ?? "system",
          note: params.note,
        });
      }

      if (typeof params.error === "string") {
        updates.errorLog = [...existing.errorLog, params.error];
        updates.retryCount = existing.retryCount + 1;
        historyEntries.push({
          timestamp: new Date().toISOString(),
          action: "error",
          by: "system",
          note: params.error,
        });

        if (existing.retryCount + 1 >= existing.maxRetries && !updates.status) {
          updates.status = "blocked";
          historyEntries.push({
            timestamp: new Date().toISOString(),
            action: "status → blocked (max retries reached)",
            by: "system",
          });
        }
      }

      if (historyEntries.length > 0) {
        updates.history = [...existing.history, ...historyEntries];
      }

      const updated = await store.update(taskId, updates);

      // Auto-resolve blocked dependents when task is marked done
      let unblockedMsg = "";
      if (updated.status === "done") {
        const unblocked = await store.resolveBlockedTasks(taskId);
        if (unblocked.length > 0) {
          unblockedMsg = `\nUnblocked ${unblocked.length} task(s): ${unblocked.map((t) => t.title).join(", ")}`;
        }
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Updated task "${updated.title}" (${taskId})\nStatus: ${updated.status} | Progress: ${updated.progress}% | Assignee: ${updated.assignee ?? "unassigned"}${unblockedMsg}`,
          },
        ],
      };
    },
  };
}
