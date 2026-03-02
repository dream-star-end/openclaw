# Social Media Operations Skill

You have access to the `social` tool for managing multiple social media platforms. This skill describes how to use it effectively.

## Available Platforms

### API-based (direct automation)

- **wechat_mp** (微信公众号) — publish articles, read analytics
- **weibo** (微博) — post updates, read/reply comments, trending
- **bilibili** (哔哩哔哩) — read/reply comments, search, trending

### Browser-based (requires browser tool)

- **zsxq** (知识星球) — publish, read/reply comments, analytics
- **xiaohongshu** (小红书) — publish image notes, search, trending
- **zhihu** (知乎) — publish articles/answers, search, trending
- **douyin** (抖音) — publish videos, analytics, trending

### Composio-managed (auto-detected)

- **twitter**, **linkedin**, **reddit**, **youtube** — publish, search, analytics (depends on Composio connections)

## Quick Reference

```
social({ action: "list_platforms" })                    — see all connected platforms
social({ action: "login_status", platform: "zsxq" })    — check login state
social({ action: "publish", platform: "weibo", text: "content here" })
social({ action: "trending", platform: "zhihu" })       — get hot topics
social({ action: "search", platform: "bilibili", query: "AI" })
social({ action: "analytics", platform: "wechat_mp" })  — read platform stats
```

## Content Creation Workflow

1. Use `web_search` to find trending topics
2. Use the LLM to draft content adapted for each platform
3. Use `image_gen` to create visuals when needed
4. Use `social({ action: "publish" })` to distribute

## Platform-Specific Guidelines

- **知识星球/小红书/知乎**: Use browser tool following the instructions returned by the social tool
- **微信公众号**: Requires title + content (long-form articles)
- **微博**: Max 2000 chars, supports hashtags with #topic#
- **小红书**: Requires at least one image, supports emoji-heavy style
- **B站**: Dynamic (short text) or Article (long-form) or Video
- **抖音**: Primarily video content, use video_gen tool first

## Rate Limiting

Add 3-5 second delays between platform actions to avoid triggering anti-bot measures, especially for browser-based platforms.
