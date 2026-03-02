export type SocialAction =
  | "list_platforms"
  | "publish"
  | "read_comments"
  | "reply_comment"
  | "read_messages"
  | "reply_message"
  | "analytics"
  | "trending"
  | "search"
  | "login_status";

export type SocialResult = {
  success: boolean;
  message: string;
  data?: unknown;
};

export type PlatformAdapter = {
  id: string;
  name: string;
  source: "composio" | "custom";
  supportedActions: SocialAction[];
  execute(action: SocialAction, params: Record<string, unknown>): Promise<SocialResult>;
};
