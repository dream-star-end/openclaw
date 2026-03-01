/**
 * QQ target normalization.
 *
 * Targets use the format:
 *   - "user:<openid>"    for C2C (private) messages
 *   - "group:<group_openid>" for group messages
 *   - Raw openid/group_openid is also accepted
 */

export function normalizeQQTarget(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const lowered = trimmed.toLowerCase();
  if (lowered.startsWith("user:")) {
    return trimmed.slice("user:".length).trim() || null;
  }
  if (lowered.startsWith("group:")) {
    return trimmed.slice("group:".length).trim() || null;
  }
  return trimmed;
}

export function looksLikeQQId(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^(user|group):/i.test(trimmed)) return true;
  // QQ openids are hex-like strings, typically 32 chars
  if (/^[A-F0-9]{32}$/i.test(trimmed)) return true;
  return false;
}

export type QQTargetInfo = {
  id: string;
  type: "user" | "group";
};

/** Parse a target string into id + type. Defaults to "user" if ambiguous. */
export function parseQQTarget(raw: string): QQTargetInfo | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const lowered = trimmed.toLowerCase();
  if (lowered.startsWith("group:")) {
    const id = trimmed.slice("group:".length).trim();
    return id ? { id, type: "group" } : null;
  }
  if (lowered.startsWith("user:")) {
    const id = trimmed.slice("user:".length).trim();
    return id ? { id, type: "user" } : null;
  }
  return { id: trimmed, type: "user" };
}
