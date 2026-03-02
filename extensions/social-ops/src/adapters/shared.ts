import type { SocialResult } from "../types.js";

export function strParam(params: Record<string, unknown>, key: string, fallback = ""): string {
  const v = params[key];
  return typeof v === "string" ? v.trim() : fallback;
}

export function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function browserInstruction(steps: string[]): SocialResult {
  return {
    success: true,
    message: steps.map((s, i) => `${i + 1}. ${s}`).join("\n"),
  };
}

export function unsupportedAction(platform: string, action: string): SocialResult {
  return { success: false, message: `Action '${action}' not supported for ${platform}` };
}
