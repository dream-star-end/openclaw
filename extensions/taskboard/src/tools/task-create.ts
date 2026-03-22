import { Type } from "@sinclair/typebox";
import type { TaskStore } from "../store.js";
import {
  createTask,
  TASK_TYPE_LABELS,
  VALID_TASK_TYPES,
  VALID_PRIORITIES,
  type TaskPriority,
  type TaskType,
} from "../types.js";

export function createTaskCreateTool(store: TaskStore) {
  return {
    name: "task_create",
    label: "Create Task",
    description:
      "Create a new task on the taskboard. Supports subtasks via parentTaskId. Returns the created task with its ID.",
    parameters: Type.Object({
      title: Type.String({ description: "Task title (required)" }),
      description: Type.Optional(Type.String({ description: "Detailed task description" })),
      type: Type.Optional(
        Type.String({
          description: `Task type: ${VALID_TASK_TYPES.map((t) => `${t} (${TASK_TYPE_LABELS[t]})`).join(", ")}`,
        }),
      ),
      priority: Type.Optional(
        Type.String({ description: `Priority: ${VALID_PRIORITIES.join(", ")}` }),
      ),
      assignee: Type.Optional(
        Type.String({ description: "Assign to an agent by ID (e.g. claude, qwen, chatgpt, main)" }),
      ),
      parentTaskId: Type.Optional(Type.String({ description: "Parent task ID for subtasks" })),
      deadline: Type.Optional(Type.String({ description: "Deadline in YYYY-MM-DD format" })),
    }),

    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const title = typeof params.title === "string" ? params.title.trim() : "";
      if (!title) {
        throw new Error("title is required");
      }

      const type =
        typeof params.type === "string" && VALID_TASK_TYPES.includes(params.type as TaskType)
          ? (params.type as TaskType)
          : "other";

      const priority =
        typeof params.priority === "string" &&
        VALID_PRIORITIES.includes(params.priority as TaskPriority)
          ? (params.priority as TaskPriority)
          : "medium";

      const assignee =
        typeof params.assignee === "string" ? params.assignee.trim() || undefined : undefined;

      const parentTaskId =
        typeof params.parentTaskId === "string" ? params.parentTaskId : undefined;

      if (parentTaskId) {
        const parent = await store.get(parentTaskId);
        if (!parent) {
          throw new Error(`Parent task ${parentTaskId} not found`);
        }
      }

      const deadline = typeof params.deadline === "string" ? params.deadline : undefined;

      const task = createTask({
        title,
        description: params.description as string,
        type,
        priority,
        assignee,
        parentTaskId,
        deadline,
      });
      await store.add(task);

      const typeLabel = TASK_TYPE_LABELS[type];
      return {
        content: [
          {
            type: "text" as const,
            text: `Created task "${title}" (${task.id})\nType: ${typeLabel} | Priority: ${priority} | Assignee: ${assignee ?? "unassigned"}${deadline ? ` | Deadline: ${deadline}` : ""}${parentTaskId ? ` | Parent: ${parentTaskId}` : ""}`,
          },
        ],
      };
    },
  };
}
