import type { AgentMessage } from "@mariozechner/pi-agent-core";
import { describe, expect, it } from "vitest";
import { castAgentMessage } from "../test-helpers/agent-message-fixtures.js";
import { dropThinkingBlocks, isAssistantMessageWithContent } from "./thinking.js";

describe("isAssistantMessageWithContent", () => {
  it("accepts assistant messages with array content and rejects others", () => {
    const assistant = castAgentMessage({
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
    });
    const user = castAgentMessage({ role: "user", content: "hi" });
    const malformed = castAgentMessage({ role: "assistant", content: "not-array" });

    expect(isAssistantMessageWithContent(assistant)).toBe(true);
    expect(isAssistantMessageWithContent(user)).toBe(false);
    expect(isAssistantMessageWithContent(malformed)).toBe(false);
  });
});

describe("dropThinkingBlocks", () => {
  it("returns the original reference when no thinking blocks are present", () => {
    const messages: AgentMessage[] = [
      castAgentMessage({ role: "user", content: "hello" }),
      castAgentMessage({ role: "assistant", content: [{ type: "text", text: "world" }] }),
    ];

    const result = dropThinkingBlocks(messages);
    expect(result).toBe(messages);
  });

  it("drops thinking blocks while preserving non-thinking assistant content", () => {
    const messages: AgentMessage[] = [
      castAgentMessage({
        role: "assistant",
        content: [
          { type: "thinking", thinking: "internal" },
          { type: "text", text: "final" },
        ],
      }),
    ];

    const result = dropThinkingBlocks(messages);
    const assistant = result[0] as Extract<AgentMessage, { role: "assistant" }>;
    expect(result).not.toBe(messages);
    expect(assistant.content).toEqual([{ type: "text", text: "final" }]);
  });

  it("keeps assistant turn structure when all content blocks were thinking", () => {
    const messages: AgentMessage[] = [
      castAgentMessage({
        role: "assistant",
        content: [{ type: "thinking", thinking: "internal-only" }],
      }),
    ];

    const result = dropThinkingBlocks(messages);
    const assistant = result[0] as Extract<AgentMessage, { role: "assistant" }>;
    expect(assistant.content).toEqual([{ type: "text", text: "" }]);
  });

  it("drops redacted_thinking blocks", () => {
    const messages: AgentMessage[] = [
      {
        role: "assistant",
        content: [
          { type: "redacted_thinking", data: "base64data" },
          { type: "thinking", thinking: "reasoning" },
          { type: "text", text: "visible" },
        ],
      } as unknown as AgentMessage,
    ];

    const result = dropThinkingBlocks(messages);
    const assistant = result[0] as Extract<AgentMessage, { role: "assistant" }>;
    expect(result).not.toBe(messages);
    expect(assistant.content).toEqual([{ type: "text", text: "visible" }]);
  });

  it("handles null/undefined content blocks without crashing", () => {
    const messages: AgentMessage[] = [
      {
        role: "assistant",
        content: [
          null as unknown,
          { type: "thinking", thinking: "hmm" },
          undefined as unknown,
          { type: "text", text: "visible" },
        ],
      } as unknown as AgentMessage,
    ];
    const result = dropThinkingBlocks(messages);
    const assistant = result[0] as Extract<AgentMessage, { role: "assistant" }>;
    expect(assistant.content).toContainEqual({ type: "text", text: "visible" });
    // null/undefined blocks should be preserved (not thinking blocks)
    expect(assistant.content.length).toBe(3);
  });

  it("handles mixed assistant and user messages with partial thinking", () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "question 1" } as AgentMessage,
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "a" },
          { type: "text", text: "answer 1" },
        ],
      } as unknown as AgentMessage,
      { role: "user", content: "question 2" } as AgentMessage,
      {
        role: "assistant",
        content: [{ type: "text", text: "answer 2" }],
      } as AgentMessage,
    ];
    const result = dropThinkingBlocks(messages);
    expect(result).not.toBe(messages);
    expect(result).toHaveLength(4);
    const a1 = result[1] as Extract<AgentMessage, { role: "assistant" }>;
    expect(a1.content).toEqual([{ type: "text", text: "answer 1" }]);
    const a2 = result[3] as Extract<AgentMessage, { role: "assistant" }>;
    expect(a2.content).toEqual([{ type: "text", text: "answer 2" }]);
  });

  it("handles empty content array", () => {
    const messages: AgentMessage[] = [
      { role: "assistant", content: [] } as unknown as AgentMessage,
    ];
    const result = dropThinkingBlocks(messages);
    expect(result).toBe(messages);
  });
});
