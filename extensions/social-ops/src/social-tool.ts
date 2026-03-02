import { Type } from "@sinclair/typebox";
import type { PlatformAdapter, SocialAction } from "./types.js";

const VALID_ACTIONS: SocialAction[] = [
  "list_platforms",
  "publish",
  "read_comments",
  "reply_comment",
  "read_messages",
  "reply_message",
  "analytics",
  "trending",
  "search",
  "login_status",
];

function text(message: string) {
  return { type: "text" as const, text: message };
}

export function createSocialTool(adapters: Map<string, PlatformAdapter>) {
  const platformList = () =>
    Array.from(adapters.values())
      .map((a) => `  ${a.id}: ${a.name} [${a.source}] - actions: ${a.supportedActions.join(", ")}`)
      .join("\n");

  return {
    name: "social",
    label: "Social Media",
    description: [
      "Manage social media accounts: publish, read comments, reply, analytics, search.",
      "Use action 'list_platforms' to see all connected platforms.",
      `Available actions: ${VALID_ACTIONS.join(", ")}.`,
    ].join(" "),
    parameters: Type.Object({
      action: Type.String({
        description: `Action to perform: ${VALID_ACTIONS.join(", ")}`,
      }),
      platform: Type.Optional(
        Type.String({ description: "Target platform id (e.g. twitter, zsxq, weibo)." }),
      ),
      text: Type.Optional(Type.String({ description: "Content text for publish/reply." })),
      title: Type.Optional(Type.String({ description: "Title for articles/posts." })),
      images: Type.Optional(
        Type.Array(Type.String(), { description: "Image paths for publishing." }),
      ),
      video: Type.Optional(Type.String({ description: "Video path for publishing." })),
      tags: Type.Optional(
        Type.Array(Type.String(), { description: "Tags/hashtags for the post." }),
      ),
      target: Type.Optional(Type.String({ description: "Target post/comment ID for reply." })),
      query: Type.Optional(Type.String({ description: "Search query." })),
      group_id: Type.Optional(Type.String({ description: "Group/community ID (for ZSXQ etc)." })),
    }),
    async execute(_toolCallId: string, args: unknown) {
      const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
      const action = (
        typeof record.action === "string" ? record.action.trim() : ""
      ) as SocialAction;

      if (action === "list_platforms" || !action) {
        const count = adapters.size;
        if (count === 0) {
          return {
            content: [
              text(
                "No social platforms connected. Configure Composio connections or platform API keys.",
              ),
            ],
            details: { platforms: [] },
          };
        }
        return {
          content: [text(`Connected platforms (${count}):\n${platformList()}`)],
          details: {
            platforms: Array.from(adapters.values()).map((a) => ({
              id: a.id,
              name: a.name,
              source: a.source,
              actions: a.supportedActions,
            })),
          },
        };
      }

      if (!VALID_ACTIONS.includes(action)) {
        return {
          content: [text(`Unknown action: ${action}. Valid actions: ${VALID_ACTIONS.join(", ")}`)],
          details: { error: "unknown_action" },
        };
      }

      const platformId =
        typeof record.platform === "string" ? record.platform.trim().toLowerCase() : "";
      if (!platformId) {
        return {
          content: [text(`platform is required. Connected platforms:\n${platformList()}`)],
          details: { error: "missing_platform" },
        };
      }

      const adapter = adapters.get(platformId);
      if (!adapter) {
        return {
          content: [
            text(`Platform '${platformId}' not found. Connected platforms:\n${platformList()}`),
          ],
          details: { error: "platform_not_found" },
        };
      }

      if (!adapter.supportedActions.includes(action)) {
        return {
          content: [
            text(
              `Action '${action}' not supported for ${adapter.name}. Supported: ${adapter.supportedActions.join(", ")}`,
            ),
          ],
          details: { error: "action_not_supported" },
        };
      }

      const result = await adapter.execute(action, record as Record<string, unknown>);
      return {
        content: [text(result.message)],
        details: {
          success: result.success,
          platform: platformId,
          action,
          ...(result.data ? { data: result.data } : {}),
        },
      };
    },
  };
}
