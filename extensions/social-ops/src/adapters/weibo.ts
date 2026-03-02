import type { PlatformAdapter, SocialAction, SocialResult } from "../types.js";
import { strParam, formatError, unsupportedAction } from "./shared.js";

const WEIBO_API = "https://api.weibo.com/2";

export function createWeiboAdapter(): PlatformAdapter {
  return {
    id: "weibo",
    name: "微博",
    source: "custom",
    supportedActions: [
      "publish",
      "read_comments",
      "reply_comment",
      "analytics",
      "search",
      "trending",
      "login_status",
    ],
    async execute(action: SocialAction, params: Record<string, unknown>): Promise<SocialResult> {
      const accessToken = (params.access_token as string) || process.env.WEIBO_ACCESS_TOKEN;
      if (!accessToken) {
        return {
          success: false,
          message: "Weibo access token not set. Set WEIBO_ACCESS_TOKEN env var.",
        };
      }

      switch (action) {
        case "login_status": {
          try {
            const resp = await fetch(
              `${WEIBO_API}/account/get_uid.json?access_token=${accessToken}`,
            );
            const data = (await resp.json()) as { uid?: number; error?: string };
            if (data.uid) {
              return { success: true, message: `Weibo: logged in as uid ${data.uid}` };
            }
            return {
              success: false,
              message: `Weibo auth failed: ${data.error ?? "invalid token"}`,
            };
          } catch (err) {
            return { success: false, message: `Weibo auth error: ${formatError(err)}` };
          }
        }

        case "publish": {
          const text = strParam(params, "text");
          if (!text) return { success: false, message: "text is required" };

          try {
            const body = new URLSearchParams({
              access_token: accessToken,
              status: text,
            });
            const resp = await fetch(`${WEIBO_API}/statuses/share.json`, {
              method: "POST",
              body,
            });
            const data = (await resp.json()) as { id?: number; error?: string };
            if (data.id) {
              return { success: true, message: `Posted! weibo id: ${data.id}`, data };
            }
            return { success: false, message: `Post failed: ${data.error ?? "unknown"}` };
          } catch (err) {
            return { success: false, message: `Post error: ${formatError(err)}` };
          }
        }

        case "read_comments": {
          const postId = strParam(params, "target");
          if (!postId) return { success: false, message: "target (post id) is required" };

          try {
            const resp = await fetch(
              `${WEIBO_API}/comments/show.json?access_token=${accessToken}&id=${postId}&count=20`,
            );
            const data = (await resp.json()) as { comments?: unknown[]; error?: string };
            return {
              success: true,
              message: `${data.comments?.length ?? 0} comments found`,
              data: data.comments,
            };
          } catch (err) {
            return {
              success: false,
              message: `Error: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }

        case "reply_comment": {
          const commentId = strParam(params, "target");
          const text = strParam(params, "text");
          if (!commentId || !text)
            return { success: false, message: "target (comment id) and text required" };

          try {
            const body = new URLSearchParams({
              access_token: accessToken,
              cid: commentId,
              id: commentId,
              comment: text,
            });
            const resp = await fetch(`${WEIBO_API}/comments/reply.json`, {
              method: "POST",
              body,
            });
            const data = (await resp.json()) as { id?: number; error?: string };
            return {
              success: !!data.id,
              message: data.id ? "Replied!" : `Failed: ${data.error}`,
              data,
            };
          } catch (err) {
            return { success: false, message: `Error: ${formatError(err)}` };
          }
        }

        case "trending": {
          try {
            const resp = await fetch(`${WEIBO_API}/trends/hourly.json?access_token=${accessToken}`);
            const data = (await resp.json()) as { trends?: unknown };
            return { success: true, message: "Weibo trending topics", data: data.trends };
          } catch (err) {
            return { success: false, message: `Error: ${formatError(err)}` };
          }
        }

        case "search": {
          const query = strParam(params, "query");
          if (!query) return { success: false, message: "query is required" };
          try {
            const resp = await fetch(
              `${WEIBO_API}/search/topics.json?access_token=${accessToken}&q=${encodeURIComponent(query)}`,
            );
            const data = await resp.json();
            return { success: true, message: `Search results for "${query}"`, data };
          } catch (err) {
            return { success: false, message: `Error: ${formatError(err)}` };
          }
        }

        case "analytics":
          return {
            success: true,
            message: [
              "Weibo analytics via API:",
              "1. User info: GET /users/show.json?uid={uid}",
              "2. Followers count, statuses count, friends count in the response.",
              "3. For detailed post analytics, use Weibo Data Center (browser needed).",
            ].join("\n"),
          };

        default:
          return unsupportedAction("Weibo", action);
      }
    },
  };
}
