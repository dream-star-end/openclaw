import type { PlatformAdapter, SocialAction, SocialResult } from "../types.js";
import { strParam, formatError, unsupportedAction } from "./shared.js";

const WECHAT_API_BASE = "https://api.weixin.qq.com/cgi-bin";

async function getAccessToken(appId: string, appSecret: string): Promise<string> {
  const url = `${WECHAT_API_BASE}/token?grant_type=client_credential&appid=${appId}&secret=${appSecret}`;
  const resp = await fetch(url);
  const data = (await resp.json()) as { access_token?: string; errmsg?: string };
  if (!data.access_token) throw new Error(`WeChat token failed: ${data.errmsg ?? "unknown"}`);
  return data.access_token;
}

export function createWechatMpAdapter(): PlatformAdapter {
  return {
    id: "wechat_mp",
    name: "微信公众号",
    source: "custom",
    supportedActions: ["publish", "read_comments", "reply_comment", "analytics", "login_status"],
    async execute(action: SocialAction, params: Record<string, unknown>): Promise<SocialResult> {
      const appId = (params.app_id as string) || process.env.WECHAT_MP_APP_ID;
      const appSecret = (params.app_secret as string) || process.env.WECHAT_MP_APP_SECRET;

      if (!appId || !appSecret) {
        return {
          success: false,
          message:
            "WeChat MP credentials not set. Set WECHAT_MP_APP_ID and WECHAT_MP_APP_SECRET env vars.",
        };
      }

      switch (action) {
        case "login_status": {
          try {
            const token = await getAccessToken(appId, appSecret);
            return {
              success: true,
              message: `WeChat MP: authenticated (token: ${token.slice(0, 8)}...)`,
            };
          } catch (err) {
            return { success: false, message: `WeChat MP auth failed: ${formatError(err)}` };
          }
        }

        case "publish": {
          const text = strParam(params, "text");
          const title = strParam(params, "title");
          if (!text) return { success: false, message: "text is required" };

          try {
            const token = await getAccessToken(appId, appSecret);

            // Draft article via freepublish API
            type ArticleResp = { errcode?: number; errmsg?: string; publish_id?: string };
            const article = {
              articles: [
                {
                  title: title || text.slice(0, 30),
                  content: text,
                  thumb_media_id: "",
                  author: "",
                  digest: text.slice(0, 120),
                  show_cover_pic: 0,
                  need_open_comment: 1,
                },
              ],
            };

            // Add draft first
            type DraftResp = { errcode?: number; errmsg?: string; media_id?: string };
            const draftResp = await fetch(`${WECHAT_API_BASE}/draft/add?access_token=${token}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(article),
            });
            const draft = (await draftResp.json()) as DraftResp;
            if (draft.errcode && draft.errcode !== 0) {
              return { success: false, message: `Draft failed: ${draft.errmsg}` };
            }

            // Then publish draft
            const pubResp = await fetch(
              `${WECHAT_API_BASE}/freepublish/submit?access_token=${token}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ media_id: draft.media_id }),
              },
            );
            const pub = (await pubResp.json()) as ArticleResp;
            if (pub.errcode && pub.errcode !== 0) {
              return { success: false, message: `Publish failed: ${pub.errmsg}` };
            }

            return {
              success: true,
              message: `Published! publish_id: ${pub.publish_id}`,
              data: pub,
            };
          } catch (err) {
            return { success: false, message: `WeChat publish error: ${formatError(err)}` };
          }
        }

        case "analytics": {
          try {
            const token = await getAccessToken(appId, appSecret);
            const today = new Date();
            const yesterday = new Date(today.getTime() - 86400000);
            const dateStr = yesterday.toISOString().slice(0, 10).replace(/-/g, "");

            type StatsResp = { list?: unknown[]; errcode?: number; errmsg?: string };
            const userResp = await fetch(
              `${WECHAT_API_BASE}/datacube/getusersummary?access_token=${token}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ begin_date: dateStr, end_date: dateStr }),
              },
            );
            const userData = (await userResp.json()) as StatsResp;
            return {
              success: true,
              message: `WeChat MP analytics for ${dateStr}`,
              data: userData.list ?? userData,
            };
          } catch (err) {
            return { success: false, message: `Analytics error: ${formatError(err)}` };
          }
        }

        case "read_comments":
          return {
            success: true,
            message: [
              "WeChat MP comment reading requires message_id.",
              "Use the WeChat MP admin panel or call:",
              "GET /cgi-bin/comment/list with access_token, msg_data_id, index, begin, count, type.",
            ].join("\n"),
          };

        case "reply_comment":
          return {
            success: true,
            message: [
              "WeChat MP comment reply requires user_comment_id.",
              "POST /cgi-bin/comment/reply with access_token, msg_data_id, index, user_comment_id, content.",
            ].join("\n"),
          };

        default:
          return unsupportedAction("WeChat MP", action);
      }
    },
  };
}
