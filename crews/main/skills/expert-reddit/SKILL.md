---
name: expert-reddit
description: Reddit 文本帖创作、提交前校验、发布与删除本人帖子。资料读取和登录走 reddit-hunter，评论投票收藏走 expert-bd。
metadata:
  openclaw:
    emoji: 📝
---

# Reddit 实验性创作与发布

根据用户提供的社区规则、讨论语境和业务目标准备标题及 Markdown 正文，工作文件放 Workspace `reddit/outputs/`。需要资料时调用 `reddit-hunter`；它目前缺少正文提取，不能据元数据猜测原帖内容。社区规则不足时请用户补充，不把未经核验的规则写成事实。

登录共用 `reddit-hunter login/export` 保存的会话。发布、提交前校验与删除使用 [reddit-publish](tools/reddit-publish/SKILL.md)。评论、回复、投票与收藏使用 `expert-bd` 的 `reddit-interact`。

仅接入现有文本帖接口；原生链接帖、图片/视频上传、草稿、定时发布、本人深层指标和自动复盘取数未接入。接口受理不证明帖子公开可见，结果未知时保留原任务并交用户在平台核实，不自动重发。
