import os from "node:os";
import path from "node:path";
import { definePluginEntry, type AnyAgentTool, type OpenClawPluginApi } from "./api.js";
import { TaskStore } from "./src/store.js";
import { createTaskCreateTool } from "./src/tools/task-create.js";
import { createTaskDependencyTool } from "./src/tools/task-dependency.js";
import { createTaskListTool } from "./src/tools/task-list.js";
import { createTaskReportTool } from "./src/tools/task-report.js";
import { createTaskUpdateTool } from "./src/tools/task-update.js";

type TaskboardConfig = {
  storePath?: string;
};

function resolveStoreDir(pluginConfig?: TaskboardConfig): string {
  if (pluginConfig?.storePath) {
    return pluginConfig.storePath.replace("~", os.homedir());
  }
  return path.join(os.homedir(), ".openclaw", "taskboard");
}

export default definePluginEntry({
  id: "taskboard",
  name: "Taskboard",
  description: "Task management for AI agents — create, delegate, track, and report on tasks",
  register(api: OpenClawPluginApi) {
    const pluginConfig = api.pluginConfig as TaskboardConfig | undefined;
    const store = new TaskStore(resolveStoreDir(pluginConfig));

    api.registerTool(createTaskCreateTool(store) as unknown as AnyAgentTool);
    api.registerTool(createTaskListTool(store) as unknown as AnyAgentTool);
    api.registerTool(createTaskUpdateTool(store) as unknown as AnyAgentTool);
    api.registerTool(createTaskDependencyTool(store) as unknown as AnyAgentTool);
    api.registerTool(createTaskReportTool(store) as unknown as AnyAgentTool);

    api.logger.info(`Taskboard plugin loaded — 5 tools registered (store: ${store.path})`);
  },
});
