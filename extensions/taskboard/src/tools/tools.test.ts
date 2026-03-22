import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TaskStore } from "../store.js";
import { createTask } from "../types.js";
import { createTaskCreateTool } from "./task-create.js";
import { createTaskDependencyTool } from "./task-dependency.js";
import { createTaskListTool } from "./task-list.js";
import { createTaskReportTool } from "./task-report.js";
import { createTaskUpdateTool } from "./task-update.js";

let tmpDir: string;
let store: TaskStore;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "taskboard-tools-test-"));
  store = new TaskStore(tmpDir);
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("task_create tool", () => {
  it("creates a basic task", async () => {
    const tool = createTaskCreateTool(store);
    const result = await tool.execute("test", { title: "Write blog post" });

    expect(result.content[0].text).toContain("Write blog post");
    const tasks = await store.load();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("Write blog post");
    expect(tasks[0].status).toBe("pending");
  });

  it("creates with all fields", async () => {
    const tool = createTaskCreateTool(store);
    await tool.execute("test", {
      title: "小红书内容策划",
      description: "3月份内容规划",
      type: "content-ops",
      priority: "high",
      assignee: "qwen",
      deadline: "2026-03-31",
    });

    const tasks = await store.load();
    expect(tasks[0].type).toBe("content-ops");
    expect(tasks[0].priority).toBe("high");
    expect(tasks[0].assignee).toBe("qwen");
    expect(tasks[0].deadline).toBe("2026-03-31");
  });

  it("rejects empty title", async () => {
    const tool = createTaskCreateTool(store);
    await expect(tool.execute("test", { title: "" })).rejects.toThrow("title is required");
    await expect(tool.execute("test", { title: "   " })).rejects.toThrow("title is required");
  });

  it("defaults unknown type to other", async () => {
    const tool = createTaskCreateTool(store);
    await tool.execute("test", { title: "Test", type: "invalid_type" });
    const tasks = await store.load();
    expect(tasks[0].type).toBe("other");
  });

  it("defaults unknown priority to medium", async () => {
    const tool = createTaskCreateTool(store);
    await tool.execute("test", { title: "Test", priority: "super_urgent" });
    const tasks = await store.load();
    expect(tasks[0].priority).toBe("medium");
  });

  it("creates subtask with valid parent", async () => {
    const tool = createTaskCreateTool(store);
    await tool.execute("test", { title: "Parent" });
    const parent = (await store.load())[0];

    await tool.execute("test", { title: "Child", parentTaskId: parent.id });
    const tasks = await store.load();
    expect(tasks).toHaveLength(2);
    expect(tasks[1].parentTaskId).toBe(parent.id);
  });

  it("rejects subtask with nonexistent parent", async () => {
    const tool = createTaskCreateTool(store);
    await expect(
      tool.execute("test", { title: "Orphan", parentTaskId: "nonexistent" }),
    ).rejects.toThrow("Parent task nonexistent not found");
  });
});

describe("task_list tool", () => {
  beforeEach(async () => {
    const tool = createTaskCreateTool(store);
    await tool.execute("test", {
      title: "Blog post",
      type: "content-ops",
      priority: "high",
      assignee: "qwen",
    });
    await tool.execute("test", {
      title: "Market research",
      type: "side-business",
      priority: "medium",
      assignee: "chatgpt",
    });
    await tool.execute("test", {
      title: "Fix bug",
      type: "open-source",
      priority: "urgent",
      assignee: "claude",
    });
  });

  it("lists all tasks", async () => {
    const tool = createTaskListTool(store);
    const result = await tool.execute("test", {});
    expect(result.content[0].text).toContain("3 task(s) found");
    expect(result.content[0].text).toContain("Blog post");
    expect(result.content[0].text).toContain("Market research");
    expect(result.content[0].text).toContain("Fix bug");
  });

  it("filters by assignee", async () => {
    const tool = createTaskListTool(store);
    const result = await tool.execute("test", { assignee: "qwen" });
    expect(result.content[0].text).toContain("1 task(s) found");
    expect(result.content[0].text).toContain("Blog post");
  });

  it("filters by type", async () => {
    const tool = createTaskListTool(store);
    const result = await tool.execute("test", { type: "side-business" });
    expect(result.content[0].text).toContain("Market research");
  });

  it("returns empty message when no matches", async () => {
    const tool = createTaskListTool(store);
    const result = await tool.execute("test", { status: "done" });
    expect(result.content[0].text).toContain("No tasks found");
  });

  it("shows overdue tasks", async () => {
    const yesterday = new Date(Date.now() - 86400000).toISOString().split("T")[0];
    const tasks = await store.load();
    await store.update(tasks[0].id, { deadline: yesterday });

    const tool = createTaskListTool(store);
    const result = await tool.execute("test", { includeOverdue: true });
    expect(result.content[0].text).toContain("OVERDUE");
    expect(result.content[0].text).toContain("1 task(s) found");
  });
});

describe("task_update tool", () => {
  let taskId: string;

  beforeEach(async () => {
    const task = createTask({ title: "Update me", assignee: "qwen" });
    await store.add(task);
    taskId = task.id;
  });

  it("updates status", async () => {
    const tool = createTaskUpdateTool(store);
    const result = await tool.execute("test", { taskId, status: "in_progress" });
    expect(result.content[0].text).toContain("in_progress");

    const task = await store.get(taskId);
    expect(task!.status).toBe("in_progress");
    expect(task!.history.some((h) => h.action.includes("in_progress"))).toBe(true);
  });

  it("updates progress", async () => {
    const tool = createTaskUpdateTool(store);
    await tool.execute("test", { taskId, progress: 50 });
    const task = await store.get(taskId);
    expect(task!.progress).toBe(50);
  });

  it("auto-marks done when progress hits 100", async () => {
    const tool = createTaskUpdateTool(store);
    await tool.execute("test", { taskId, progress: 100 });
    const task = await store.get(taskId);
    expect(task!.status).toBe("done");
  });

  it("clamps progress to 0-100", async () => {
    const tool = createTaskUpdateTool(store);
    await tool.execute("test", { taskId, progress: 150 });
    let task = await store.get(taskId);
    expect(task!.progress).toBe(100);

    await tool.execute("test", { taskId, progress: -10 });
    task = await store.get(taskId);
    expect(task!.progress).toBe(0);
  });

  it("records error and increments retryCount", async () => {
    const tool = createTaskUpdateTool(store);
    await tool.execute("test", { taskId, error: "API timeout" });
    const task = await store.get(taskId);
    expect(task!.retryCount).toBe(1);
    expect(task!.errorLog).toContain("API timeout");
  });

  it("blocks task after max retries", async () => {
    const tool = createTaskUpdateTool(store);
    await store.update(taskId, { maxRetries: 2 });

    await tool.execute("test", { taskId, error: "Fail 1" });
    let task = await store.get(taskId);
    expect(task!.status).not.toBe("blocked");

    await tool.execute("test", { taskId, error: "Fail 2" });
    task = await store.get(taskId);
    expect(task!.status).toBe("blocked");
    expect(task!.retryCount).toBe(2);
  });

  it("adds note to history", async () => {
    const tool = createTaskUpdateTool(store);
    await tool.execute("test", { taskId, note: "Waiting for user feedback" });
    const task = await store.get(taskId);
    expect(task!.history.some((h) => h.note === "Waiting for user feedback")).toBe(true);
  });

  it("rejects unknown task", async () => {
    const tool = createTaskUpdateTool(store);
    await expect(tool.execute("test", { taskId: "nonexistent" })).rejects.toThrow("not found");
  });

  it("auto-unblocks dependents when done", async () => {
    const taskB = createTask({ title: "Blocked task" });
    await store.add(taskB);
    await store.addDependency(taskB.id, taskId);
    await store.update(taskB.id, { status: "blocked" });

    const tool = createTaskUpdateTool(store);
    const result = await tool.execute("test", { taskId, status: "done" });
    expect(result.content[0].text).toContain("Unblocked 1 task");

    const b = await store.get(taskB.id);
    expect(b!.status).toBe("pending");
  });
});

describe("task_dependency tool", () => {
  it("adds valid dependency", async () => {
    const taskA = createTask({ title: "First" });
    const taskB = createTask({ title: "Second" });
    await store.add(taskA);
    await store.add(taskB);

    const tool = createTaskDependencyTool(store);
    const result = await tool.execute("test", { taskId: taskB.id, dependsOn: taskA.id });
    expect(result.content[0].text).toContain("depends on");

    const b = await store.get(taskB.id);
    expect(b!.dependencies).toContain(taskA.id);
  });

  it("rejects cycle", async () => {
    const taskA = createTask({ title: "A" });
    const taskB = createTask({ title: "B" });
    await store.add(taskA);
    await store.add(taskB);

    const tool = createTaskDependencyTool(store);
    await tool.execute("test", { taskId: taskB.id, dependsOn: taskA.id });
    await expect(tool.execute("test", { taskId: taskA.id, dependsOn: taskB.id })).rejects.toThrow(
      "cycle",
    );
  });

  it("rejects missing params", async () => {
    const tool = createTaskDependencyTool(store);
    await expect(tool.execute("test", {})).rejects.toThrow("required");
  });
});

describe("task_report tool", () => {
  it("generates report with stats", async () => {
    await store.add(createTask({ title: "Active task" }));
    const done = createTask({ title: "Done task" });
    done.status = "done";
    await store.add(done);

    const tool = createTaskReportTool(store);
    const result = await tool.execute("test", {});
    expect(result.content[0].text).toContain("Task Report");
    expect(result.content[0].text).toContain("Total: 2");
    expect(result.content[0].text).toContain("Done: 1");
  });

  it("flags overdue tasks", async () => {
    const yesterday = new Date(Date.now() - 86400000).toISOString().split("T")[0];
    const overdue = createTask({ title: "Overdue task", deadline: yesterday });
    await store.add(overdue);

    const tool = createTaskReportTool(store);
    const result = await tool.execute("test", {});
    expect(result.content[0].text).toContain("Overdue");
    expect(result.content[0].text).toContain("Overdue task");
  });

  it("filters by since timestamp", async () => {
    const old = createTask({ title: "Old task" });
    old.updatedAt = "2026-01-01T00:00:00.000Z";
    const recent = createTask({ title: "Recent task" });
    recent.updatedAt = "2026-03-22T12:00:00.000Z";

    await store.add(old);
    await store.add(recent);

    const tool = createTaskReportTool(store);
    const result = await tool.execute("test", { since: "2026-03-01T00:00:00.000Z" });
    expect(result.content[0].text).toContain("Updated since last report (1)");
    expect(result.content[0].text).toContain("Recent task");
    expect(result.content[0].text).not.toContain("Old task");
  });

  it("reports worthReporting=false when no changes", async () => {
    const done = createTask({ title: "Done" });
    done.status = "done";
    await store.add(done);

    const tool = createTaskReportTool(store);
    const result = (await tool.execute("test", {})) as {
      content: { text: string }[];
      details: { worthReporting: boolean };
    };
    expect(result.details.worthReporting).toBe(false);
    expect(result.content[0].text).toContain("No significant changes");
  });

  it("marks tasks as reported when markReported=true", async () => {
    const task = createTask({ title: "To report" });
    await store.add(task);

    const tool = createTaskReportTool(store);
    await tool.execute("test", { markReported: true });

    const updated = await store.get(task.id);
    expect(updated!.lastReportedAt).toBeDefined();
  });
});
