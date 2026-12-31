---
name: reddit-hunter
description: Reddit 搜索、社区信息流、帖子与评论元数据读取、用户主页读取及登录会话管理。默认先登录；发帖走 expert-reddit，评论投票收藏走 expert-bd。
metadata:
  openclaw:
    emoji: 🔎
    requires:
      bins:
        - python3
---

# Reddit 实验功能

先登录再读取，不自动尝试游客路径。日常请求使用保存的 HTTP 会话；实验接口可能失效或返回不完整字段，如实交付已取得的数据。

## 登录

```bash
reddit-hunter login --account default
reddit-hunter login-status --account default
reddit-hunter export --account default
reddit-hunter check --account default
```

`login` 打开固定的 Camoufox 专用有头持久 session/profile `reddit`。只有返回 `browser_status:ready`、`headed:true`、`persistent:true` 时才告知窗口已打开；这不表示账号已登录。等用户在该窗口完成登录和人工验证并确认后，再执行 `export`，不自动轮询。

`export` 从当前运行的专用窗口读取完整 HttpOnly 会话和同次 UA，经 HTTP 首页确认实际用户后原子保存；失败保留旧会话及窗口，成功关闭专用窗口。`login-status` 只检查窗口，`check` 才在线检查 API 身份。不同账号使用不同 `--account`，同一 alias 不覆盖另一用户。不要从浏览器数据库、其他窗口或旧 Cookie 拼接凭据。

状态默认保存在 `~/.openclaw/logins/reddit/`，由 `.openclaw` 持久化；`REDDIT_API_HOME` 可指定隔离目录。代理按 `PLATFORM_API_REDDIT_PROXY`、`PLATFORM_API_PROXY`、Camoufox `reddit`/default 配置选择；空环境变量表示直连，不隐式读取 HTTP(S)_PROXY。浏览器登录需要 HTTP(S) 代理，HTTP 日常请求复用同一出口。

## 读取

```bash
reddit-hunter search '关键词' --max-pages 1 --sort relevance --time month
reddit-hunter feed
reddit-hunter feed --subreddit Python --sort new
reddit-hunter post 'https://www.reddit.com/r/社区/comments/帖子ID/slug/'
reddit-hunter comments 'https://www.reddit.com/r/社区/comments/帖子ID/slug/' --max-pages 3
reddit-hunter user-posts 用户名
reddit-hunter user 用户名
```

示例中的社区、帖子 ID、slug 与用户名替换为真实值。搜索/评论页数为 1–40，默认 1；评论上限指首屏之后继续访问的页面数。可用 `--account` 指定已保存会话。

当前帖子和评论主要返回元素属性，**没有正文提取**；用户帖子仅首屏，账号资料可能不可得。搜索标题、游标和重复结果存在限制，不依赖多页结果的 `next_cursor` 宣称完整覆盖；评论遍历没有可靠的全量标记。`completeness:not_verified` 表示完整性未核验，不能称为全量评论、完整用户历史或已读到正文。没有媒体下载、通知、私信或关注能力。

遇 `AUTH_REQUIRED` 按登录流程处理；`RISK_CONTROL` 或验证页停止交用户在平台处理；`RATE_LIMITED` 停止本次请求。不要自动求解验证码、反复重登、换出口或改走浏览器采集绕行。工具不自动重试。
