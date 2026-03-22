import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TaskStore } from "./store.js";
import { createTask } from "./types.js";

let tmpDir: string;
let store: TaskStore;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "taskboard-test-"));
  store = new TaskStore(tmpDir);
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("TaskStore CRUD", () => {
  it("starts empty", async () => {
    const tasks = await store.load();
    expect(tasks).toEqual([]);
  });

  it("adds and retrieves a task", async () => {
    const task = createTask({ title: "Write blog post", type: "content-ops", priority: "high" });
    await store.add(task);

    const retrieved = await store.get(task.id);
    expect(retrieved).toBeDefined();
    expect(retrieved!.title).toBe("Write blog post");
    expect(retrieved!.type).toBe("content-ops");
    expect(retrieved!.priority).toBe("high");
    expect(retrieved!.status).toBe("pending");
    expect(retrieved!.progress).toBe(0);
    expect(retrieved!.history).toHaveLength(1);
    expect(retrieved!.history[0].action).toBe("created");
  });

  it("rejects duplicate task id", async () => {
    const task = createTask({ title: "Test" });
    await store.add(task);
    await expect(store.add(task)).rejects.toThrow("already exists");
  });

  it("updates a task", async () => {
    const task = createTask({ title: "Research competitors" });
    await store.add(task);

    const updated = await store.update(task.id, {
      status: "in_progress",
      progress: 30,
      assignee: "qwen",
    });

    expect(updated.status).toBe("in_progress");
    expect(updated.progress).toBe(30);
    expect(updated.assignee).toBe("qwen");
    expect(updated.id).toBe(task.id); // id unchanged
    expect(updated.updatedAt).toBeDefined();
  });

  it("update rejects unknown task", async () => {
    await expect(store.update("nonexistent", { status: "done" })).rejects.toThrow("not found");
  });

  it("update cannot change id", async () => {
    const task = createTask({ title: "Test" });
    await store.add(task);
    const updated = await store.update(task.id, { id: "hacked" } as Partial<typeof task>);
    expect(updated.id).toBe(task.id);
  });

  it("removes a task", async () => {
    const task = createTask({ title: "To delete" });
    await store.add(task);

    const removed = await store.remove(task.id);
    expect(removed).toBe(true);

    const remaining = await store.load();
    expect(remaining).toHaveLength(0);
  });

  it("remove returns false for unknown task", async () => {
    const removed = await store.remove("nonexistent");
    expect(removed).toBe(false);
  });

  it("persists across store instances", async () => {
    const task = createTask({ title: "Persistent" });
    await store.add(task);

    const store2 = new TaskStore(tmpDir);
    const tasks = await store2.load();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe("Persistent");
  });
});

describe("TaskStore filtering", () => {
  beforeEach(async () => {
    await store.add(createTask({ title: "A", type: "content-ops", priority: "high" }));
    const taskB = createTask({ title: "B", type: "side-business", priority: "low" });
    taskB.assignee = "qwen";
    await store.add(taskB);
    const taskC = createTask({ title: "C", type: "open-source", priority: "high" });
    taskC.status = "done";
    await store.add(taskC);
  });

  it("filters by status", async () => {
    const pending = await store.list({ status: "pending" });
    expect(pending).toHaveLength(2);
    const done = await store.list({ status: "done" });
    expect(done).toHaveLength(1);
    expect(done[0].title).toBe("C");
  });

  it("filters by priority", async () => {
    const high = await store.list({ priority: "high" });
    expect(high).toHaveLength(2);
  });

  it("filters by type", async () => {
    const media = await store.list({ type: "content-ops" });
    expect(media).toHaveLength(1);
    expect(media[0].title).toBe("A");
  });

  it("filters by assignee", async () => {
    const qwen = await store.list({ assignee: "qwen" });
    expect(qwen).toHaveLength(1);
    expect(qwen[0].title).toBe("B");
  });

  it("returns all with no filter", async () => {
    const all = await store.list();
    expect(all).toHaveLength(3);
  });
});

describe("TaskStore dependencies", () => {
  it("adds a dependency", async () => {
    const taskA = createTask({ title: "A" });
    const taskB = createTask({ title: "B" });
    await store.add(taskA);
    await store.add(taskB);

    const updated = await store.addDependency(taskB.id, taskA.id);
    expect(updated.dependencies).toContain(taskA.id);
  });

  it("rejects self-dependency", async () => {
    const task = createTask({ title: "Self" });
    await store.add(task);
    await expect(store.addDependency(task.id, task.id)).rejects.toThrow("cycle");
  });

  it("rejects direct cycle A->B->A", async () => {
    const taskA = createTask({ title: "A" });
    const taskB = createTask({ title: "B" });
    await store.add(taskA);
    await store.add(taskB);

    await store.addDependency(taskB.id, taskA.id); // B depends on A
    await expect(store.addDependency(taskA.id, taskB.id)).rejects.toThrow("cycle"); // A depends on B = cycle
  });

  it("rejects transitive cycle A->B->C->A", async () => {
    const taskA = createTask({ title: "A" });
    const taskB = createTask({ title: "B" });
    const taskC = createTask({ title: "C" });
    await store.add(taskA);
    await store.add(taskB);
    await store.add(taskC);

    await store.addDependency(taskB.id, taskA.id); // B depends on A
    await store.addDependency(taskC.id, taskB.id); // C depends on B
    await expect(store.addDependency(taskA.id, taskC.id)).rejects.toThrow("cycle"); // A depends on C = cycle
  });

  it("allows valid dependency chain", async () => {
    const taskA = createTask({ title: "A" });
    const taskB = createTask({ title: "B" });
    const taskC = createTask({ title: "C" });
    await store.add(taskA);
    await store.add(taskB);
    await store.add(taskC);

    await store.addDependency(taskB.id, taskA.id); // B depends on A
    await store.addDependency(taskC.id, taskB.id); // C depends on B
    // This is a valid chain: A -> B -> C (no cycle)

    const c = await store.get(taskC.id);
    expect(c!.dependencies).toContain(taskB.id);
  });

  it("does not duplicate existing dependency", async () => {
    const taskA = createTask({ title: "A" });
    const taskB = createTask({ title: "B" });
    await store.add(taskA);
    await store.add(taskB);

    await store.addDependency(taskB.id, taskA.id);
    await store.addDependency(taskB.id, taskA.id); // duplicate

    const b = await store.get(taskB.id);
    expect(b!.dependencies.filter((d) => d === taskA.id)).toHaveLength(1);
  });

  it("rejects dependency on nonexistent task", async () => {
    const task = createTask({ title: "A" });
    await store.add(task);
    await expect(store.addDependency(task.id, "nonexistent")).rejects.toThrow(
      "cycle or is invalid",
    );
  });
});

describe("TaskStore dependency resolution", () => {
  it("unblocks task when dependency completes", async () => {
    const taskA = createTask({ title: "A" });
    const taskB = createTask({ title: "B" });
    await store.add(taskA);
    await store.add(taskB);

    await store.addDependency(taskB.id, taskA.id);
    await store.update(taskB.id, { status: "blocked" });
    await store.update(taskA.id, { status: "done" });

    const unblocked = await store.resolveBlockedTasks(taskA.id);
    expect(unblocked).toHaveLength(1);
    expect(unblocked[0].id).toBe(taskB.id);

    const b = await store.get(taskB.id);
    expect(b!.status).toBe("pending");
    expect(b!.history.some((h) => h.action === "unblocked")).toBe(true);
  });

  it("does not unblock if other dependencies still pending", async () => {
    const taskA = createTask({ title: "A" });
    const taskB = createTask({ title: "B" });
    const taskC = createTask({ title: "C" });
    await store.add(taskA);
    await store.add(taskB);
    await store.add(taskC);

    await store.addDependency(taskC.id, taskA.id);
    await store.addDependency(taskC.id, taskB.id);
    await store.update(taskC.id, { status: "blocked" });
    await store.update(taskA.id, { status: "done" });
    // B is still pending

    const unblocked = await store.resolveBlockedTasks(taskA.id);
    expect(unblocked).toHaveLength(0);

    const c = await store.get(taskC.id);
    expect(c!.status).toBe("blocked"); // still blocked
  });
});

describe("TaskStore overdue and reporting", () => {
  it("finds overdue tasks", async () => {
    const yesterday = new Date(Date.now() - 86400000).toISOString().split("T")[0];
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split("T")[0];

    const overdue = createTask({ title: "Overdue", deadline: yesterday });
    const onTime = createTask({ title: "On time", deadline: tomorrow });
    const done = createTask({ title: "Done overdue", deadline: yesterday });
    done.status = "done";

    await store.add(overdue);
    await store.add(onTime);
    await store.add(done);

    const overdues = await store.getOverdueTasks();
    expect(overdues).toHaveLength(1);
    expect(overdues[0].title).toBe("Overdue");
  });

  it("finds tasks needing report since timestamp", async () => {
    const old = createTask({ title: "Old" });
    old.updatedAt = "2026-01-01T00:00:00.000Z";
    const recent = createTask({ title: "Recent" });
    recent.updatedAt = "2026-03-22T12:00:00.000Z";
    const done = createTask({ title: "Done" });
    done.status = "done";

    await store.add(old);
    await store.add(recent);
    await store.add(done);

    const needsReport = await store.getTasksNeedingReport("2026-03-01T00:00:00.000Z");
    expect(needsReport).toHaveLength(1);
    expect(needsReport[0].title).toBe("Recent");
  });
});

describe("TaskStore crash safety", () => {
  it("survives sequential writes", async () => {
    const task = createTask({ title: "Initial" });
    await store.add(task);

    // Sequential updates should not corrupt data
    for (let i = 0; i < 10; i++) {
      await store.update(task.id, { progress: i * 10 });
    }

    const final = await store.get(task.id);
    expect(final).toBeDefined();
    expect(final!.progress).toBe(90);
  });

  it("handles corrupted JSON gracefully", async () => {
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir(tmpDir, { recursive: true });
    await writeFile(path.join(tmpDir, "tasks.json"), "not valid json{{{", "utf-8");

    const tasks = await store.load();
    expect(tasks).toEqual([]); // graceful fallback
  });

  it("handles non-array JSON gracefully", async () => {
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir(tmpDir, { recursive: true });
    await writeFile(path.join(tmpDir, "tasks.json"), '{"not": "array"}', "utf-8");

    const tasks = await store.load();
    expect(tasks).toEqual([]);
  });
});

describe("TaskStore task ID format", () => {
  it("generates UUID-based task IDs", () => {
    const task = createTask({ title: "UUID test" });
    expect(task.id).toMatch(/^task-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("generates unique IDs", () => {
    const ids = new Set(Array.from({ length: 100 }, () => createTask({ title: "Test" }).id));
    expect(ids.size).toBe(100);
  });
});

describe("TaskStore subtasks", () => {
  it("lists subtasks by parentTaskId", async () => {
    const parent = createTask({ title: "Parent project" });
    const child1 = createTask({ title: "Subtask 1", parentTaskId: parent.id });
    const child2 = createTask({ title: "Subtask 2", parentTaskId: parent.id });
    const unrelated = createTask({ title: "Unrelated" });

    await store.add(parent);
    await store.add(child1);
    await store.add(child2);
    await store.add(unrelated);

    const subtasks = await store.list({ parentTaskId: parent.id });
    expect(subtasks).toHaveLength(2);
    expect(subtasks.map((t) => t.title).sort()).toEqual(["Subtask 1", "Subtask 2"]);
  });
});
