---
name: reddit-interact
description: Reddit 实验性评论、回复、删除本人评论、帖子与评论投票、帖子收藏及取消，共用 reddit-hunter 登录。
metadata:
  openclaw:
    requires:
      bins:
        - python3
---

# Reddit 互动（实验）

按 `expert-bd` 核对目标、内容与已有授权；登录用 `reddit-hunter login/export`。读取也由 `reddit-hunter` 执行，但目前不提取正文，需要用户提供或确认真实讨论语境，不依据评论元数据编造回复。

```bash
reddit-interact comment --post-id t3_真实ID --body-file /绝对路径/reply.md
reddit-interact reply --post-id t3_真实ID --comment-id t1_真实ID --body-file /绝对路径/reply.md --confirm
reddit-interact delete-comment --comment-id t1_真实ID --confirm
reddit-interact vote --post-id t3_真实ID --direction UP --confirm
reddit-interact vote --comment-id t1_真实ID --direction NONE --confirm
reddit-interact save --post-id t3_真实ID --state SAVED --confirm
```

默认预览不发送；已有授权且预览一致时加 `--confirm`。投票方向为 UP/DOWN/NONE，NONE 撤销；收藏状态 SAVED/NONE，NONE 取消。支持 `--account`。删除仅用于本人评论；回复需要真实帖子 ID 和父评论 ID。仅接入这些动作，没有私信、关注或自动回复。

`status:submitted` 不是送达、公开可见或最终账号状态证明，核对业务返回；`OUTCOME_UNKNOWN` 不自动重发，交用户在平台核实。验证码、限频和失效会话按 `reddit-hunter` 的错误流程处理。结果存本次 Workspace `bd/` 联络日志，失败或未知不记为已互动。
