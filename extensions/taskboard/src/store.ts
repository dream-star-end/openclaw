import fsp from "node:fs/promises";
import path from "node:path";
import type { FileLockOptions } from "./lock.js";
import { withFileLock } from "./lock.js";
import type { Task } from "./types.js";

const DEFAULT_LOCK_OPTIONS: FileLockOptions = {
  retries: { retries: 10, factor: 1.5, minTimeout: 50, maxTimeout: 2000 },
  stale: 30000,
};

/**
 * File-based task store with atomic writes and file locking.
 * Serializes concurrent writes via process-scoped file locks.
 */
export class TaskStore {
  private readonly filePath: string;

  constructor(storeDir: string) {
    this.filePath = path.join(storeDir, "tasks.json");
  }

  get path(): string {
    return this.filePath;
  }

  private async ensureDir(): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fsp.mkdir(dir, { recursive: true });
  }

  async load(): Promise<Task[]> {
    try {
      const data = await fsp.readFile(this.filePath, "utf-8");
      const parsed = JSON.parse(data);
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed as Task[];
    } catch {
      return [];
    }
  }

  private async save(tasks: Task[]): Promise<void> {
    await this.ensureDir();
    await withFileLock(this.filePath, DEFAULT_LOCK_OPTIONS, async () => {
      const tmpPath = `${this.filePath}.tmp.${process.pid}`;
      const content = JSON.stringify(tasks, null, 2);
      await fsp.writeFile(tmpPath, content, "utf-8");
      await fsp.rename(tmpPath, this.filePath);
    });
  }

  async add(task: Task): Promise<Task> {
    const tasks = await this.load();
    if (tasks.some((t) => t.id === task.id)) {
      throw new Error(`Task ${task.id} already exists`);
    }
    tasks.push(task);
    await this.save(tasks);
    return task;
  }

  async get(taskId: string): Promise<Task | undefined> {
    const tasks = await this.load();
    return tasks.find((t) => t.id === taskId);
  }

  async update(taskId: string, updates: Partial<Task>): Promise<Task> {
    const tasks = await this.load();
    const index = tasks.findIndex((t) => t.id === taskId);
    if (index < 0) {
      throw new Error(`Task ${taskId} not found`);
    }
    const updated = {
      ...tasks[index],
      ...updates,
      id: tasks[index].id, // never allow id change
      updatedAt: new Date().toISOString(),
    };
    tasks[index] = updated;
    await this.save(tasks);
    return updated;
  }

  async remove(taskId: string): Promise<boolean> {
    const tasks = await this.load();
    const filtered = tasks.filter((t) => t.id !== taskId);
    if (filtered.length === tasks.length) {
      return false;
    }
    await this.save(filtered);
    return true;
  }

  async list(filter?: {
    status?: Task["status"];
    assignee?: string;
    priority?: Task["priority"];
    type?: Task["type"];
    parentTaskId?: string;
  }): Promise<Task[]> {
    let tasks = await this.load();
    if (!filter) return tasks;
    if (filter.status) tasks = tasks.filter((t) => t.status === filter.status);
    if (filter.assignee) tasks = tasks.filter((t) => t.assignee === filter.assignee);
    if (filter.priority) tasks = tasks.filter((t) => t.priority === filter.priority);
    if (filter.type) tasks = tasks.filter((t) => t.type === filter.type);
    if (filter.parentTaskId) tasks = tasks.filter((t) => t.parentTaskId === filter.parentTaskId);
    return tasks;
  }

  /**
   * Validate that adding dependency `dependsOn` to `taskId` does not create a cycle.
   * Uses DFS on the dependency graph.
   */
  async validateNoCycle(taskId: string, dependsOn: string): Promise<boolean> {
    const tasks = await this.load();
    const taskMap = new Map(tasks.map((t) => [t.id, t]));

    // Check both tasks exist
    if (!taskMap.has(taskId) || !taskMap.has(dependsOn)) {
      return false;
    }

    // Self-dependency
    if (taskId === dependsOn) {
      return false;
    }

    // DFS: check if taskId is reachable from dependsOn
    const visited = new Set<string>();
    const stack = [dependsOn];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (current === taskId) {
        return false; // cycle detected
      }
      if (visited.has(current)) continue;
      visited.add(current);
      const task = taskMap.get(current);
      if (task) {
        for (const dep of task.dependencies) {
          stack.push(dep);
        }
      }
    }
    return true;
  }

  async addDependency(taskId: string, dependsOn: string): Promise<Task> {
    const valid = await this.validateNoCycle(taskId, dependsOn);
    if (!valid) {
      throw new Error(
        `Adding dependency ${dependsOn} to ${taskId} would create a cycle or is invalid`,
      );
    }

    const tasks = await this.load();
    const index = tasks.findIndex((t) => t.id === taskId);
    if (index < 0) {
      throw new Error(`Task ${taskId} not found`);
    }

    if (tasks[index].dependencies.includes(dependsOn)) {
      return tasks[index]; // already exists
    }

    tasks[index].dependencies.push(dependsOn);
    tasks[index].updatedAt = new Date().toISOString();
    await this.save(tasks);
    return tasks[index];
  }

  /**
   * Find tasks that were blocked by `completedTaskId` and can now be unblocked.
   */
  async resolveBlockedTasks(completedTaskId: string): Promise<Task[]> {
    const tasks = await this.load();
    const unblocked: Task[] = [];

    for (const task of tasks) {
      if (task.status !== "blocked" && task.status !== "pending") continue;
      if (!task.dependencies.includes(completedTaskId)) continue;

      // Check if all other dependencies are also done
      const allDepsDone = task.dependencies.every((depId) => {
        if (depId === completedTaskId) return true;
        const dep = tasks.find((t) => t.id === depId);
        return dep?.status === "done";
      });

      if (allDepsDone) {
        unblocked.push(task);
      }
    }

    // Update unblocked tasks
    if (unblocked.length > 0) {
      for (const task of unblocked) {
        const idx = tasks.findIndex((t) => t.id === task.id);
        if (idx >= 0) {
          tasks[idx].status = "pending";
          tasks[idx].updatedAt = new Date().toISOString();
          tasks[idx].history.push({
            timestamp: new Date().toISOString(),
            action: "unblocked",
            by: "system",
            note: `Dependency ${completedTaskId} completed`,
          });
        }
      }
      await this.save(tasks);
    }

    return unblocked;
  }

  async getOverdueTasks(): Promise<Task[]> {
    const tasks = await this.load();
    const now = new Date().toISOString().split("T")[0];
    return tasks.filter(
      (t) => t.deadline && t.deadline <= now && t.status !== "done" && t.status !== "cancelled",
    );
  }

  async getTasksNeedingReport(since?: string): Promise<Task[]> {
    const tasks = await this.load();
    return tasks.filter((t) => {
      if (t.status === "done" || t.status === "cancelled") return false;
      if (!since) return true;
      return t.updatedAt > since;
    });
  }
}
