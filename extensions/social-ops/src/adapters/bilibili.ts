import type { PlatformAdapter, SocialAction, SocialResult } from "../types.js";
import { strParam, browserInstruction, formatError, unsupportedAction } from "./shared.js";
export function createBilibiliAdapter(): PlatformAdapter {
  return {
    id: "bilibili",
    name: "哔哩哔哩",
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
      const sessdata = process.env.BILIBILI_SESSDATA;
      const csrf = process.env.BILIBILI_CSRF;

      switch (action) {
        case "login_status": {
          if (!sessdata) {
            return {
              success: false,
              message:
                "Bilibili credentials not set. Set BILIBILI_SESSDATA env var (from browser cookies).",
            };
          }
          try {
            const resp = await fetch("https://api.bilibili.com/x/web-interface/nav", {
              headers: { Cookie: `SESSDATA=${sessdata}` },
            });
            const data = (await resp.json()) as {
              data?: { uname?: string; mid?: number };
              code?: number;
            };
            if (data.data?.uname) {
              return {
                success: true,
                message: `Bilibili: logged in as ${data.data.uname} (mid: ${data.data.mid})`,
              };
            }
            return { success: false, message: "Bilibili: not logged in or SESSDATA expired" };
          } catch (err) {
            return { success: false, message: `Error: ${formatError(err)}` };
          }
        }

        case "publish": {
          const text = strParam(params, "text");
          return {
            success: true,
            message: [
              "Bilibili publishing options:",
              "1. Dynamic (动态 - text/image post):",
              "   Use browser: browser({ action: 'navigate', url: 'https://t.bilibili.com/' })",
              "   Click 'Post Dynamic', add content, publish",
              "2. Article (专栏 - long-form):",
              "   browser({ action: 'navigate', url: 'https://member.bilibili.com/article-text/home' })",
              `   Write article with content: "${text.slice(0, 50)}..."`,
              "3. Video (视频投稿):",
              "   browser({ action: 'navigate', url: 'https://member.bilibili.com/platform/upload/video/frame' })",
              "   Upload video, fill metadata, submit",
            ].join("\n"),
          };
        }

        case "read_comments": {
          const target = strParam(params, "target");
          if (!target || !sessdata) {
            return {
              success: false,
              message: "target (oid/video aid) and BILIBILI_SESSDATA required",
            };
          }
          try {
            const resp = await fetch(
              `https://api.bilibili.com/x/v2/reply?type=1&oid=${target}&sort=2&pn=1&ps=20`,
              { headers: { Cookie: `SESSDATA=${sessdata}` } },
            );
            const data = (await resp.json()) as { data?: { replies?: unknown[] } };
            const count = data.data?.replies?.length ?? 0;
            return { success: true, message: `${count} comments found`, data: data.data?.replies };
          } catch (err) {
            return { success: false, message: `Error: ${formatError(err)}` };
          }
        }

        case "reply_comment": {
          const target = strParam(params, "target");
          const text = strParam(params, "text");
          if (!target || !text || !sessdata || !csrf) {
            return {
              success: false,
              message: "target, text, BILIBILI_SESSDATA, and BILIBILI_CSRF required",
            };
          }
          try {
            const body = new URLSearchParams({
              oid: target,
              type: "1",
              message: text,
              csrf,
            });
            const resp = await fetch("https://api.bilibili.com/x/v2/reply/add", {
              method: "POST",
              headers: { Cookie: `SESSDATA=${sessdata}` },
              body,
            });
            const data = (await resp.json()) as { code?: number; message?: string };
            return {
              success: data.code === 0,
              message: data.code === 0 ? "Replied!" : `Failed: ${data.message}`,
            };
          } catch (err) {
            return { success: false, message: `Error: ${formatError(err)}` };
          }
        }

        case "analytics":
          return browserInstruction([
            "browser({ action: 'navigate', url: 'https://member.bilibili.com/platform/data-up/overview' })",
            "browser({ action: 'snapshot' }) to read dashboard data",
            "Key metrics: plays, likes, coins, favorites, followers",
          ]);

        case "search": {
          const query = strParam(params, "query");
          return browserInstruction([
            `browser({ action: 'navigate', url: 'https://search.bilibili.com/all?keyword=${encodeURIComponent(query)}' })`,
            "browser({ action: 'snapshot' }) to get results",
          ]);
        }

        case "trending":
          return browserInstruction([
            "browser({ action: 'navigate', url: 'https://www.bilibili.com/v/popular/rank/all' })",
            "browser({ action: 'snapshot' }) to read the ranking list",
          ]);

        default:
          return unsupportedAction("Bilibili", action);
      }
    },
  };
}
