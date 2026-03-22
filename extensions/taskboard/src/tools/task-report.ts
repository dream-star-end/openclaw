import { Type } from "@sinclair/typebox";
import type { TaskStore } from "../store.js";

export function createTaskReportTool(store: TaskStore) {
  return {
    name: "task_report",
    label: "Task Report",
    description:
      "Generate a progress report. Compares against last report time to show only changes. Returns whether a report is worth sending to the user.",
    parameters: Type.Object({
      since: Type.Optional(
        Type.String({
          description:
            "ISO timestamp to compare against. Only tasks updated after this time are included. If omitted, shows all active tasks.",
        }),
      ),
      markReported: Type.Optional(
        Type.Boolean({
          description: "If true, update lastReportedAt on all reported tasks",
        }),
      ),
    }),

    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const since = typeof params.since === "string" ? params.since : undefined;
      const markReported = params.markReported === true;

      const changed = await store.getTasksNeedingReport(since);
      const overdue = await store.getOverdueTasks();
      const allTasks = await store.load();

      const stats = {
        total: allTasks.length,
        pending: allTasks.filter((t) => t.status === "pending").length,
        inProgress: allTasks.filter((t) => t.status === "in_progress" || t.status === "assigned")
          .length,
        blocked: allTasks.filter((t) => t.status === "blocked").length,
        done: allTasks.filter((t) => t.status === "done").length,
        overdue: overdue.length,
        changedSinceLastReport: changed.length,
      };

      const worthReporting = changed.length > 0 || overdue.length > 0;

      let report = `📊 Task Report\n`;
      report += `Total: ${stats.total} | Active: ${stats.inProgress} | Pending: ${stats.pending} | Blocked: ${stats.blocked} | Done: ${stats.done}\n`;

      if (overdue.length > 0) {
        report += `\n⚠️ Overdue (${overdue.length}):\n`;
        for (const t of overdue) {
          report += `  - ${t.title} (deadline: ${t.deadline}, assignee: ${t.assignee ?? "none"})\n`;
        }
      }

      if (changed.length > 0) {
        report += `\n📝 Updated since last report (${changed.length}):\n`;
        for (const t of changed) {
          const lastAction = t.history.length > 0 ? t.history[t.history.length - 1] : null;
          report += `  - ${t.title} [${t.status}] ${t.progress}%`;
          if (lastAction?.note) report += ` — ${lastAction.note}`;
          report += "\n";
        }
      }

      if (!worthReporting) {
        report += "\nNo significant changes to report.";
      }

      // Mark tasks as reported
      if (markReported && changed.length > 0) {
        const now = new Date().toISOString();
        for (const t of changed) {
          await store.update(t.id, { lastReportedAt: now });
        }
      }

      return {
        content: [{ type: "text" as const, text: report }],
        details: { stats, worthReporting },
      };
    },
  };
}
