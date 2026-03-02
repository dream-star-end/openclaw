import type { PlatformAdapter, SocialAction, SocialResult } from "../types.js";
import { strParam, browserInstruction, unsupportedAction } from "./shared.js";

export function createXiaohongshuAdapter(): PlatformAdapter {
  return {
    id: "xiaohongshu",
    name: "小红书",
    source: "custom",
    supportedActions: [
      "publish",
      "read_comments",
      "reply_comment",
      "search",
      "trending",
      "login_status",
    ],
    async execute(action: SocialAction, params: Record<string, unknown>): Promise<SocialResult> {
      switch (action) {
        case "login_status":
          return browserInstruction([
            "browser({ action: 'navigate', url: 'https://www.xiaohongshu.com' })",
            "browser({ action: 'snapshot' }) - look for user avatar/profile link",
            "If not logged in, scan QR code with the Xiaohongshu app.",
          ]);

        case "publish": {
          const text = strParam(params, "text");
          return browserInstruction([
            "browser({ action: 'navigate', url: 'https://creator.xiaohongshu.com/publish/publish' })",
            "browser({ action: 'snapshot' }) - find the editor",
            "Upload images via file input (required for XHS posts)",
            `Type content: "${text.slice(0, 50)}..."`,
            "Add tags if provided, then click publish",
            "Important: XHS requires at least one image for regular posts. For text-only, use the 'note' format.",
          ]);
        }

        case "read_comments":
          return browserInstruction([
            "Navigate to the post URL",
            "browser({ action: 'snapshot' }) to extract comments",
            "Scroll down for more comments if needed",
          ]);

        case "reply_comment":
          return browserInstruction([
            "Navigate to the target post",
            "Find the reply button for the specific comment",
            "Click reply, type response, submit",
          ]);

        case "search": {
          const query = strParam(params, "query");
          return browserInstruction([
            `browser({ action: 'navigate', url: 'https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(query)}' })`,
            "browser({ action: 'snapshot' }) to get results",
          ]);
        }

        case "trending":
          return browserInstruction([
            "browser({ action: 'navigate', url: 'https://www.xiaohongshu.com/explore' })",
            "browser({ action: 'snapshot' }) to see trending topics/posts",
          ]);

        default:
          return unsupportedAction("Xiaohongshu", action);
      }
    },
  };
}
