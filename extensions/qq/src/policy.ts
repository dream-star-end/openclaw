import type { AllowlistMatch } from "openclaw/plugin-sdk";

export type QQAllowlistMatch = AllowlistMatch<"wildcard" | "id">;

function normalizeAllowEntry(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "*") return "*";
  return trimmed.replace(/^qq:/i, "").trim().toLowerCase();
}

export function resolveQQAllowlistMatch(params: {
  allowFrom: Array<string | number>;
  senderId: string;
}): QQAllowlistMatch {
  const allowFrom = params.allowFrom
    .map((entry) => normalizeAllowEntry(String(entry)))
    .filter(Boolean);
  if (allowFrom.length === 0) return { allowed: false };
  if (allowFrom.includes("*")) {
    return { allowed: true, matchKey: "*", matchSource: "wildcard" };
  }
  const senderNorm = normalizeAllowEntry(params.senderId);
  if (senderNorm && allowFrom.includes(senderNorm)) {
    return { allowed: true, matchKey: senderNorm, matchSource: "id" };
  }
  return { allowed: false };
}

export function isQQGroupAllowed(params: {
  groupPolicy: "open" | "allowlist" | "disabled";
  allowFrom: Array<string | number>;
  groupId: string;
}): boolean {
  if (params.groupPolicy === "disabled") return false;
  if (params.groupPolicy === "open") return true;
  return resolveQQAllowlistMatch({
    allowFrom: params.allowFrom,
    senderId: params.groupId,
  }).allowed;
}
