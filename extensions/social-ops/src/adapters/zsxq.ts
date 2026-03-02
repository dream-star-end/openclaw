import type { PlatformAdapter, SocialAction, SocialResult } from "../types.js";
import { strParam, browserInstruction, unsupportedAction } from "./shared.js";

export function createZsxqAdapter(): PlatformAdapter {
  return {
    id: "zsxq",
    name: "知识星球",
    source: "custom",
    supportedActions: [
      "publish",
      "read_comments",
      "reply_comment",
      "analytics",
      "login_status",
      "search",
    ],
    async execute(action: SocialAction, params: Record<string, unknown>): Promise<SocialResult> {
      switch (action) {
        case "login_status":
          return browserInstruction([
            "browser({ action: 'navigate', url: 'https://wx.zsxq.com' })",
            "browser({ action: 'snapshot' }) - check if login page or dashboard",
            "If not logged in, navigate to login page and scan QR with WeChat.",
          ]);

        case "publish": {
          const text = strParam(params, "text");
          const groupId = strParam(params, "group_id");
          return browserInstruction([
            `browser({ action: 'navigate', url: 'https://wx.zsxq.com/group/${groupId || "{group_id}"}' })`,
            "browser({ action: 'snapshot' }) - find the post input area",
            "browser({ action: 'act', acts: [{kind: 'click', ref: '{input_ref}'}] }) - click input",
            `browser({ action: 'act', acts: [{kind: 'type', ref: '{input_ref}', text: '${text.slice(0, 50)}...'}] })`,
            "Click the submit button",
            "Note: Add 2-3s delays between actions to avoid detection.",
          ]);
        }

        case "read_comments":
          return browserInstruction([
            "Navigate to the target post URL",
            "browser({ action: 'snapshot' }) to get page content",
            "Parse comment elements from the snapshot",
          ]);

        case "reply_comment":
          return browserInstruction([
            "Navigate to the target post",
            "Find the reply button for the target comment",
            "Click reply, type response, submit",
          ]);

        case "analytics":
          return browserInstruction([
            "browser({ action: 'navigate', url: 'https://wx.zsxq.com/group/{group_id}/data' })",
            "browser({ action: 'snapshot' }) to read stats",
            "Key metrics: member count, posts today, total posts, active members.",
          ]);

        case "search": {
          const query = strParam(params, "query");
          return browserInstruction([
            `browser({ action: 'navigate', url: 'https://wx.zsxq.com/search?keyword=${encodeURIComponent(query)}' })`,
            "browser({ action: 'snapshot' }) to get results",
          ]);
        }

        default:
          return unsupportedAction("ZSXQ", action);
      }
    },
  };
}
