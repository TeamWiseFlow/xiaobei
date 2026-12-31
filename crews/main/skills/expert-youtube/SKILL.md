---
name: expert-youtube
description: YouTube 频道定位、视频和 Shorts 创作 Brief、视频发布与 Studio 续接、定时和封面标签设置、本人作品指标复盘及频道创建。搜索和下载使用 youtube-hunter，互动使用 expert-bd。
metadata:
  openclaw:
    emoji: 🎬
---

# YouTube 频道运营

内容调研用 `youtube-hunter` 搜索视频、频道、评论与播放列表，视频拆解用 hunter 下载后交 `viral-chaser`。建立 `youtube/ref/`、`youtube/outputs/`、`youtube/calibration/` 保存原始样本、产出与真实指标；缺少频道定位、受众或发布目标时先根据已知业务整理草案，确认后再保存长期运营策略。

你负责选题、标题简介、结构与制作 Brief；视频全案交 content-producer。Brief 写清成片比例/时长、素材绝对路径、口播与视觉目标和验收标准。Shorts 以实际内容形式识别，不只凭时长推断；标题、简介和封面分别准备。

本人作品取数与指标入库使用 [youtube-engagement](tools/youtube-engagement/SKILL.md)。已有 Google 账号需要开频道时用 [youtube-channel](tools/youtube-channel/SKILL.md)，不因 user get me 失败就自动开频道。登录由 `youtube-hunter login/export` 管理。

视频上传、公开或私享、定时、标签和封面设置，以及明确授权的视频删除，使用 [youtube-publish](tools/youtube-publish/SKILL.md)。复用已有账号及 Xiaobei Browser 的原专属 profile；先预览，已有动作授权后执行。API 自动上传仍有兼容限制，`check` 只验证登录。`STUDIO_ACTION_REQUIRED` 时按返回的原专属窗口与清单交用户在 Studio 继续；即使底层标为 `RISK_CONTROL`，也不能据此判定账号认证失败或无发布权限，不反复重登、重试上传。页面是否要求验证以实际显示为准。分别报告自动上传、网页发布和结案结果，网页已发布时不概括为整次发布失败。发布工具保存防重收据并自动记录真实作品链接；已创建但后续设置失败时按视频 ID 在 Studio 补设置，禁止整条重发。手工完成后调用 `youtube-publish reconcile` 刷新会话、核对作品归属并回写收据与记录。创建成功不等于公开可播，报告实际返回的状态。后续由 youtube-engagement 取数。需要平台 AI 声明时在 Studio 完成，不宣称脚本已设置。收益、留存曲线、受众画像等缺少接口的数据明确留空。

评论/回复、点赞、稍后观看、订阅和直播文字互动使用 `expert-bd`；公开直播与聊天读取仍使用 `youtube-hunter live`，本包不收纳这些写操作。
