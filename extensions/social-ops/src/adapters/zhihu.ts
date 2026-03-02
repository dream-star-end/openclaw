import type { PlatformAdapter, SocialAction, SocialResult } from "../types.js";
import { strParam, browserInstruction, unsupportedAction } from "./shared.js";

export function createZhihuAdapter(): PlatformAdapter {
  return {
    id: "zhihu",
    name: "知乎",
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
            "browser({ action: 'navigate', url: 'https://www.zhihu.com' })",
            "browser({ action: 'snapshot' }) - look for user avatar/profile link",
            "If not logged in, login via phone or QR code.",
          ]);

        case "publish": {
          const text = strParam(params, "text");
          const title = strParam(params, "title");
          return {
            success: true,
            message: [
              "To publish on Zhihu via browser:",
              "For an article:",
              "  1. browser({ action: 'navigate', url: 'https://zhuanlan.zhihu.com/write' })",
              `  2. Enter title: "${title || text.slice(0, 30)}"`,
              "  3. Enter content in the editor",
              "  4. Add topics, then click publish",
              "For an answer:",
              "  1. Navigate to the target question page",
              "  2. Click 'Write Answer'",
              "  3. Enter answer content",
              "  4. Submit",
              "For a thought (想法):",
              "  1. browser({ action: 'navigate', url: 'https://www.zhihu.com' })",
              "  2. Find and click the 'Write a thought' input",
              `  3. Type content: "${text.slice(0, 50)}..."`,
              "  4. Submit",
            ].join("\n"),
          };
        }

        case "read_comments":
          return browserInstruction([
            "Navigate to the answer/article URL",
            "browser({ action: 'snapshot' }) to get page content",
            "Comments are usually below the answer content",
          ]);

        case "reply_comment":
          return browserInstruction([
            "Navigate to the target answer/article",
            "Find the reply button for the comment",
            "Click reply, type, submit",
          ]);

        case "search": {
          const query = strParam(params, "query");
          return browserInstruction([
            `browser({ action: 'navigate', url: 'https://www.zhihu.com/search?type=content&q=${encodeURIComponent(query)}' })`,
            "browser({ action: 'snapshot' }) to get search results",
          ]);
        }

        case "trending":
          return browserInstruction([
            "browser({ action: 'navigate', url: 'https://www.zhihu.com/hot' })",
            "browser({ action: 'snapshot' }) to read the hot list",
          ]);

        default:
          return unsupportedAction("Zhihu", action);
      }
    },
  };
}
