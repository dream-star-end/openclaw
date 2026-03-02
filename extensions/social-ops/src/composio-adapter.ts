import type { PlatformAdapter, SocialAction, SocialResult } from "./types.js";

type ComposioConnection = {
  id: string;
  appName: string;
  status: string;
};

const ACTION_MAP: Record<SocialAction, Record<string, string>> = {
  publish: {
    twitter: "TWITTER_CREATION_OF_A_POST",
    linkedin: "LINKEDIN_CREATE_LINKED_IN_POST",
    reddit: "REDDIT_CREATE_A_POST",
  },
  read_comments: {
    twitter: "TWITTER_BOOKMARKS_BY_USER",
    reddit: "REDDIT_LIST_COMMENTS_FOR_POST",
  },
  reply_comment: {
    twitter: "TWITTER_CREATION_OF_A_POST",
    reddit: "REDDIT_CREATE_COMMENT",
  },
  analytics: {
    twitter: "TWITTER_USER_LOOKUP_ME",
    youtube: "YOUTUBE_GET_CHANNEL_STATISTICS",
  },
  search: {
    twitter: "TWITTER_SEARCH_TWEETS",
    reddit: "REDDIT_SEARCH_SUBREDDIT",
  },
  trending: {},
  read_messages: {},
  reply_message: {},
  login_status: {},
  list_platforms: {},
};

async function composioRequest<T>(
  apiKey: string,
  endpoint: string,
  opts?: { method?: string; body?: unknown },
): Promise<T> {
  const resp = await fetch(`https://backend.composio.dev/api${endpoint}`, {
    method: opts?.method ?? "GET",
    headers: {
      "x-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: opts?.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`Composio API ${resp.status}: ${text.slice(0, 300)}`);
  }
  return resp.json() as Promise<T>;
}

export async function discoverComposioConnections(apiKey: string): Promise<ComposioConnection[]> {
  type ListResponse = { items?: ComposioConnection[] };
  const data = await composioRequest<ListResponse>(
    apiKey,
    "/v1/connectedAccounts?showActiveOnly=true",
  );
  return (data.items ?? []).filter((c) => c.status === "ACTIVE");
}

async function executeComposioAction(
  apiKey: string,
  actionName: string,
  params: Record<string, unknown>,
  connectionId: string,
): Promise<unknown> {
  type ActionResponse = { data?: unknown; error?: string };
  const resp = await composioRequest<ActionResponse>(apiKey, `/v2/actions/${actionName}/execute`, {
    method: "POST",
    body: {
      connectedAccountId: connectionId,
      input: params,
    },
  });
  if (resp.error) throw new Error(resp.error);
  return resp.data;
}

export function createComposioAdapter(
  connection: ComposioConnection,
  apiKey: string,
): PlatformAdapter {
  const appName = connection.appName.toLowerCase();

  const supportedActions: SocialAction[] = [];
  for (const [action, mapping] of Object.entries(ACTION_MAP)) {
    if (mapping[appName]) {
      supportedActions.push(action as SocialAction);
    }
  }
  supportedActions.push("login_status");

  return {
    id: appName,
    name: connection.appName,
    source: "composio",
    supportedActions,
    async execute(action: SocialAction, params: Record<string, unknown>): Promise<SocialResult> {
      if (action === "login_status") {
        return { success: true, message: `${connection.appName}: connected (via Composio)` };
      }

      const actionName = ACTION_MAP[action]?.[appName];
      if (!actionName) {
        return {
          success: false,
          message: `Action '${action}' not supported for ${connection.appName}`,
        };
      }

      try {
        const data = await executeComposioAction(apiKey, actionName, params, connection.id);
        return { success: true, message: "OK", data };
      } catch (err) {
        return {
          success: false,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}
