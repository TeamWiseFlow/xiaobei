---
name: reddit-publish
description: Reddit 文本帖校验、发布和删除本人帖子，共用 reddit-hunter 的登录会话。
---

# Reddit 文本帖发布

先按 `reddit-hunter` 完成登录。正文保存为 UTF-8 Markdown 文件；已有目标和内容授权时沿用，不要求重复确认。

```bash
reddit-publish validate --subreddit-id t5_真实ID --title '标题' --body-file /绝对路径/body.md
reddit-publish create --subreddit 社区名 --title '标题' --body-file /绝对路径/body.md
reddit-publish create --subreddit 社区名 --title '标题' --body-file /绝对路径/body.md --confirm
reddit-publish delete --post-id t3_真实ID --confirm
```

`create/delete` 默认预览，不发平台请求；确认执行时加 `--confirm`。`validate` 仅请求提交前校验，不发帖；有真实社区 ID 时可用，不自行猜 ID。校验错误仍需看返回 `fieldErrors`。支持 `--account`；create 可选 `--flair-id` 与 `--flair-text`（同时提供）、`--nsfw`、`--spoiler`。删除仅用于已授权删除的本人帖子。

返回 `status:submitted` 仅表示收到平台响应；核对 `data` 中的业务状态、完整帖子 ID 与 permalink。未知结果或缺少明确受理证据时不重发。没有自动公开可见性核验。成功后用 `published-track record --platform reddit` 记录真实发布链接、账号、标题和原始工作目录；失败或未知不登记为成功。

仅文本帖可用；不支持原生链接帖、图片/视频、草稿、定时和自动取数。遇验证码、限频或会话错误按 `reddit-hunter` 处理，不绕行。
