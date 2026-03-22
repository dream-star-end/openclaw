import { Type } from "@sinclair/typebox";
import type { TaskStore } from "../store.js";
import { TASK_TYPE_LABELS, VALID_TASK_TYPES, type Task } from "../types.js";

function formatTask(t: Task, index: number): string {
  const status = t.status === "done" ? "✓" : t.status === "blocked" ? "⊘" : " ";
  const assignee = t.assignee ? `@${t.assignee}` : "unassigned";
  const deadline = t.deadline ? ` due:${t.deadline}` : "";
  const progress = t.progress > 0 ? ` ${t.progress}%` : "";
  const overdue =
    t.deadline &&
    t.deadline <= new Date().toISOString().split("T")[0] &&
    t.status !== "done" &&
    t.status !== "cancelled"
      ? " ⚠️OVERDUE"
      : "";
  return `${index + 1}. [${status}] ${t.title} (${t.priority}) ${assignee}${deadline}${progress}${overdue}\n   id:${t.id} status:${t.status} type:${t.type}`;
}

export function createTaskListTool(store: TaskStore) {
  return {
    name: "task_list",
    label: "List Tasks",
    description:
      "List tasks from the taskboard. Filter by status, assignee, priority, type, or parent task.",
    parameters: Type.Object({
      status: Type.Optional(
        Type.String({
          description:
            "Filter by status: pending, assigned, in_progress, review, done, blocked, cancelled",
        }),
      ),
      assignee: Type.Optional(
        Type.String({ description: "Filter by agent: claude, qwen, chatgpt, main" }),
      ),
      priority: Type.Optional(
        Type.String({ description: "Filter by priority: low, medium, high, urgent" }),
      ),
      type: Type.Optional(
        Type.String({
          description: `Filter by type: ${VALID_TASK_TYPES.map((t) => `${t} (${TASK_TYPE_LABELS[t]})`).join(", ")}`,
        }),
      ),
      parentTaskId: Type.Optional(Type.String({ description: "List subtasks of a parent task" })),
      includeOverdue: Type.Optional(Type.Boolean({ description: "Only show overdue tasks" })),
    }),

    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const filter: Parameters<typeof store.list>[0] = {};
      if (typeof params.status === "string") filter.status = params.status as Task["status"];
      if (typeof params.assignee === "string") filter.assignee = params.assignee;
      if (typeof params.priority === "string")
        filter.priority = params.priority as Task["priority"];
      if (typeof params.type === "string") filter.type = params.type as Task["type"];
      if (typeof params.parentTaskId === "string") filter.parentTaskId = params.parentTaskId;

      let tasks = await store.list(Object.keys(filter).length > 0 ? filter : undefined);

      if (params.includeOverdue === true) {
        const now = new Date().toISOString().split("T")[0];
        tasks = tasks.filter(
          (t) => t.deadline && t.deadline <= now && t.status !== "done" && t.status !== "cancelled",
        );
      }

      if (tasks.length === 0) {
        return {
          content: [{ type: "text" as const, text: "No tasks found matching the filter." }],
        };
      }

      const text = tasks.map((t, i) => formatTask(t, i)).join("\n");
      const summary = `${tasks.length} task(s) found`;

      return {
        content: [{ type: "text" as const, text: `${summary}\n\n${text}` }],
      };
    },
  };
}
