import { Type } from "@sinclair/typebox";
import type { TaskStore } from "../store.js";

export function createTaskDependencyTool(store: TaskStore) {
  return {
    name: "task_dependency",
    label: "Task Dependency",
    description:
      "Add a dependency between tasks. Task A depends on Task B means B must complete before A can start. Rejects cycles.",
    parameters: Type.Object({
      taskId: Type.String({ description: "The task that has the dependency (will wait)" }),
      dependsOn: Type.String({ description: "The task that must complete first" }),
    }),

    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const taskId = typeof params.taskId === "string" ? params.taskId : "";
      const dependsOn = typeof params.dependsOn === "string" ? params.dependsOn : "";

      if (!taskId || !dependsOn) {
        throw new Error("Both taskId and dependsOn are required");
      }

      const updated = await store.addDependency(taskId, dependsOn);

      const depTask = await store.get(dependsOn);
      return {
        content: [
          {
            type: "text" as const,
            text: `Added dependency: "${updated.title}" now depends on "${depTask?.title ?? dependsOn}".\nDependencies: ${updated.dependencies.join(", ")}`,
          },
        ],
      };
    },
  };
}
