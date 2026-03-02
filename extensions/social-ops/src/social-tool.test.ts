import { describe, it, expect } from "vitest";
import { createSocialTool } from "./social-tool.js";
import type { PlatformAdapter, SocialAction, SocialResult } from "./types.js";

function mockAdapter(overrides?: Partial<PlatformAdapter>): PlatformAdapter {
  return {
    id: "test_platform",
    name: "Test Platform",
    source: "custom",
    supportedActions: ["publish", "login_status"],
    async execute(_action: SocialAction, _params: Record<string, unknown>): Promise<SocialResult> {
      return { success: true, message: "ok" };
    },
    ...overrides,
  };
}

function exec(tool: ReturnType<typeof createSocialTool>, args: Record<string, unknown>) {
  return tool.execute("call-1", args) as Promise<{
    content: Array<{ type: string; text: string }>;
    details: Record<string, unknown>;
  }>;
}

describe("createSocialTool", () => {
  it("list_platforms returns connected platforms", async () => {
    const adapters = new Map([["test", mockAdapter({ id: "test" })]]);
    const tool = createSocialTool(adapters);
    const result = await exec(tool, { action: "list_platforms" });
    expect(result.content[0].text).toContain("Connected platforms");
    expect(result.content[0].text).toContain("test");
  });

  it("list_platforms returns empty message when no adapters", async () => {
    const tool = createSocialTool(new Map());
    const result = await exec(tool, { action: "list_platforms" });
    expect(result.content[0].text).toContain("No social platforms connected");
  });

  it("rejects unknown action", async () => {
    const tool = createSocialTool(new Map([["x", mockAdapter()]]));
    const result = await exec(tool, { action: "fly_to_moon" });
    expect(result.content[0].text).toContain("Unknown action");
    expect(result.details.error).toBe("unknown_action");
  });

  it("requires platform for non-list actions", async () => {
    const tool = createSocialTool(new Map([["x", mockAdapter()]]));
    const result = await exec(tool, { action: "publish" });
    expect(result.content[0].text).toContain("platform is required");
    expect(result.details.error).toBe("missing_platform");
  });

  it("reports platform not found", async () => {
    const tool = createSocialTool(new Map([["twitter", mockAdapter({ id: "twitter" })]]));
    const result = await exec(tool, { action: "publish", platform: "instagram" });
    expect(result.content[0].text).toContain("not found");
    expect(result.details.error).toBe("platform_not_found");
  });

  it("reports unsupported action for platform", async () => {
    const adapter = mockAdapter({ id: "test", supportedActions: ["login_status"] });
    const tool = createSocialTool(new Map([["test", adapter]]));
    const result = await exec(tool, { action: "publish", platform: "test" });
    expect(result.content[0].text).toContain("not supported");
    expect(result.details.error).toBe("action_not_supported");
  });

  it("delegates to adapter and returns result", async () => {
    const adapter = mockAdapter({
      id: "test",
      async execute() {
        return { success: true, message: "published!", data: { id: 42 } };
      },
    });
    const tool = createSocialTool(new Map([["test", adapter]]));
    const result = await exec(tool, { action: "publish", platform: "test", text: "hello" });
    expect(result.content[0].text).toBe("published!");
    expect(result.details.success).toBe(true);
    expect(result.details.data).toEqual({ id: 42 });
  });

  it("handles empty action as list_platforms", async () => {
    const tool = createSocialTool(new Map([["x", mockAdapter({ id: "x" })]]));
    const result = await exec(tool, {});
    expect(result.content[0].text).toContain("Connected platforms");
  });
});
