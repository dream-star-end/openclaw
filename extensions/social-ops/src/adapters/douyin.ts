import type { PlatformAdapter, SocialAction, SocialResult } from "../types.js";
import { strParam, browserInstruction, formatError, unsupportedAction } from "./shared.js";
export function createDouyinAdapter(): PlatformAdapter {
  return {
    id: "douyin",
    name: "抖音",
    source: "custom",
    supportedActions: ["publish", "analytics", "search", "trending", "login_status"],
    async execute(action: SocialAction, params: Record<string, unknown>): Promise<SocialResult> {
      const clientKey = process.env.DOUYIN_CLIENT_KEY;
      const accessToken = process.env.DOUYIN_ACCESS_TOKEN;

      switch (action) {
        case "login_status": {
          if (!clientKey || !accessToken) {
            return {
              success: false,
              message:
                "Douyin credentials not set. Set DOUYIN_CLIENT_KEY and DOUYIN_ACCESS_TOKEN env vars. Get them from https://open.douyin.com",
            };
          }
          try {
            const resp = await fetch("https://open.douyin.com/oauth/userinfo/", {
              headers: { "access-token": accessToken },
            });
            const data = (await resp.json()) as { data?: { nickname?: string }; message?: string };
            if (data.data?.nickname) {
              return { success: true, message: `Douyin: logged in as ${data.data.nickname}` };
            }
            return { success: false, message: `Douyin auth failed: ${data.message ?? "invalid"}` };
          } catch (err) {
            return { success: false, message: `Error: ${formatError(err)}` };
          }
        }

        case "publish": {
          const video = strParam(params, "video");
          const text = strParam(params, "text");
          if (!video) {
            return {
              success: true,
              message: [
                "Douyin publishing requires a video file.",
                "To publish via browser (for image notes/carousel):",
                "1. browser({ action: 'navigate', url: 'https://creator.douyin.com/creator-micro/content/upload' })",
                "2. Upload video/images, add description, publish",
              ].join("\n"),
            };
          }
          return {
            success: true,
            message: [
              "Douyin video publishing via API:",
              "1. Upload video to Douyin (POST /video/upload/)",
              "2. Create item with video_id (POST /video/create/)",
              `Description: ${text.slice(0, 50)}`,
              "Note: Requires video upload step first. Use the browser for easier publishing.",
            ].join("\n"),
          };
        }

        case "analytics":
          return {
            success: true,
            message: [
              "Douyin analytics via Open API:",
              "- Fans data: GET /fans/data/ (requires user_data scope)",
              "- Video data: GET /item/data/ with item_ids",
              "For detailed creator analytics, use browser:",
              "  browser({ action: 'navigate', url: 'https://creator.douyin.com/creator-micro/data/overview' })",
            ].join("\n"),
          };

        case "search": {
          const query = strParam(params, "query");
          return browserInstruction([
            `browser({ action: 'navigate', url: 'https://www.douyin.com/search/${encodeURIComponent(query)}' })`,
            "browser({ action: 'snapshot' }) to get results",
          ]);
        }

        case "trending":
          return browserInstruction([
            "browser({ action: 'navigate', url: 'https://www.douyin.com/hot' })",
            "browser({ action: 'snapshot' }) to read the hot list",
          ]);

        default:
          return unsupportedAction("Douyin", action);
      }
    },
  };
}
