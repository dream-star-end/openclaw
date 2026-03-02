# Cross-Platform Content Strategy Skill

When the user asks you to create content for social media, follow this workflow:

## 1. Content Adaptation Matrix

Each platform has different content requirements:

| Platform   | Format                           | Length              | Visual                | Tone                       |
| ---------- | -------------------------------- | ------------------- | --------------------- | -------------------------- |
| 知识星球   | Deep insight + discussion prompt | 500-2000 chars      | Optional              | Professional, value-dense  |
| 微信公众号 | Article with sections            | 2000-10000 chars    | Cover image required  | Polished, educational      |
| 微博       | Short take + hashtags            | 140-2000 chars      | 1-9 images            | Casual, trending           |
| 小红书     | Image note with emoji            | 200-1000 chars      | 1-9 images (required) | Trendy, 种草 style         |
| 知乎       | In-depth answer/article          | 1000-5000 chars     | Diagrams helpful      | Authoritative, data-driven |
| 抖音       | Video script                     | 15-60s script       | Video required        | Catchy, fast-paced         |
| B站        | Video + text companion           | Video + 500 chars   | Video or images       | Community-friendly         |
| Twitter    | Thread or single post            | 280 chars per tweet | Optional              | Concise, English           |

## 2. Content Pipeline

```
Topic Selection → Research → Draft → Platform Adaptation → Visual Creation → Review → Publish
```

### Topic Selection

- Check trending: `social({ action: "trending", platform: "zhihu" })` + `social({ action: "trending", platform: "weibo" })`
- Use `web_search` for industry news
- Check user's content calendar if available

### Platform Adaptation

From a single core idea, create platform-specific versions:

- Strip to key message for 微博/Twitter
- Add educational framing for 知乎/公众号
- Add visual hooks for 小红书
- Create discussion prompt for 知识星球

### Visual Creation

- `image_gen({ action: "generate", prompt: "...", model: "wanx2.1-t2i-turbo" })` for quick images
- `image_gen({ action: "generate", prompt: "...", model: "dall-e-3" })` for high-quality English content
- `video_gen({ action: "generate", prompt: "..." })` for video platforms

## 3. Publishing Cadence

Recommended daily schedule (Beijing time):

- 07:00-08:00: 知识星球 (morning insight)
- 10:00-11:00: 微信公众号 (article)
- 12:00-13:00: 微博 (midday engagement)
- 15:00-16:00: 小红书 (afternoon browse peak)
- 18:00-19:00: 知乎 (evening reading)
- 20:00-21:00: B站/抖音 (evening video peak)

Use `cron` tool to schedule automated publishing at these times.

## 4. Engagement Response

When monitoring comments:

1. Prioritize questions (they drive engagement)
2. Reply within 2 hours when possible
3. Use platform-appropriate tone
4. Reference user's domain expertise from USER.md
