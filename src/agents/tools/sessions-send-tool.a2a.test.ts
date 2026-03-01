import { describe, expect, it, vi } from "vitest";

vi.mock("../../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config/config.js")>();
  return {
    ...actual,
    loadConfig: () => ({
      agents: {
        list: [
          { id: "qwen", name: "qwen" },
          { id: "claude", name: "Claude智能助手" },
          { id: "main", name: "小助手" },
        ],
      },
    }),
  };
});

import { formatRelayMessage } from "./sessions-send-tool.a2a.js";

describe("formatRelayMessage", () => {
  it("formats with agent display names from config", () => {
    const result = formatRelayMessage({
      senderSessionKey: "agent:qwen:feishu:group:oc_123",
      receiverSessionKey: "agent:claude:feishu:group:oc_123",
      text: "Hello, can you help?",
    });
    expect(result).toContain("[qwen → Claude智能助手]");
    expect(result).toContain("Hello, can you help?");
  });

  it("falls back to agent id when name is not configured", () => {
    const result = formatRelayMessage({
      senderSessionKey: "agent:unknown-agent:feishu:group:oc_123",
      receiverSessionKey: "agent:main:feishu:group:oc_123",
      text: "test message",
    });
    expect(result).toContain("unknown-agent");
    expect(result).toContain("小助手");
    expect(result).toContain("test message");
  });

  it("includes emoji prefix and markdown formatting", () => {
    const result = formatRelayMessage({
      senderSessionKey: "agent:qwen:feishu:group:oc_123",
      receiverSessionKey: "agent:claude:feishu:group:oc_123",
      text: "some text",
    });
    expect(result).toMatch(/^💬 \*\*\[/);
    expect(result).toContain("**[qwen → Claude智能助手]**");
  });
});
