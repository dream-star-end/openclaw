import * as fs from "node:fs/promises";
import * as path from "node:path";

export const DASHSCOPE_BASE = "https://dashscope.aliyuncs.com/api/v1";

export function resolveDashScopeApiKey(): string | undefined {
  return (
    process.env.DASHSCOPE_API_KEY ??
    process.env.BAILIAN_API_KEY ??
    process.env.ALIBABA_CLOUD_API_KEY
  );
}

export async function httpJson<T>(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: unknown },
): Promise<T> {
  const resp = await fetch(url, {
    method: opts.method ?? "GET",
    headers: opts.headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`HTTP ${resp.status}: ${text.slice(0, 500)}`);
  }
  return resp.json() as Promise<T>;
}

export async function downloadMedia(url: string, destPath: string): Promise<void> {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Download failed: ${resp.status}`);
  }
  const buffer = Buffer.from(await resp.arrayBuffer());
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, buffer);
}

export type DashScopeTaskResult = {
  task_status?: string;
  task_id?: string;
  video_url?: string;
  results?: Array<{ url?: string }>;
  message?: string;
};

export async function pollDashScopeTask(
  apiKey: string,
  taskId: string,
  opts?: { maxWaitMs?: number; intervalMs?: number },
): Promise<string[]> {
  const maxWaitMs = opts?.maxWaitMs ?? 360_000;
  const intervalMs = opts?.intervalMs ?? 5_000;
  const start = Date.now();

  while (Date.now() - start < maxWaitMs) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const resp = await httpJson<{ output: DashScopeTaskResult }>(
      `${DASHSCOPE_BASE}/tasks/${taskId}`,
      { headers: { Authorization: `Bearer ${apiKey}` } },
    );
    const status = resp.output.task_status;
    if (status === "SUCCEEDED") {
      if (resp.output.video_url) {
        return [resp.output.video_url];
      }
      const urls = (resp.output.results ?? []).map((r) => r.url ?? "").filter(Boolean);
      if (urls.length > 0) {
        return urls;
      }
      throw new Error("Task succeeded but no output URL found");
    }
    if (status === "FAILED" || status === "CANCELLED") {
      throw new Error(`Task ${status}: ${resp.output.message ?? "unknown"}`);
    }
  }
  throw new Error(`Task timed out (${maxWaitMs / 1000}s)`);
}

export function getMediaOutDir(workspaceDir: string | null | undefined, subdir: string): string {
  const base = workspaceDir
    ? path.join(workspaceDir, "media", subdir)
    : path.join(process.cwd(), "media", subdir);
  return base;
}

export function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
