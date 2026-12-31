---
name: youtube-publish
description: YouTube 视频发布预览、API 上传尝试与 Studio 续接，设置标题简介、标签封面、公开范围和定时，核对发布结果并保存防重收据与记录；按明确授权删除自己的视频。
---

# YouTube 视频发布

复用 `youtube-hunter login/export` 保存的账号及其原 `youtube` 专属 profile、指纹与 UA，通过 Xiaobei Browser 执行网页部分；不新增 Chromium、依赖包或浏览器安装。原 profile 或导出身份缺失/变化时停止，按原登录入口重新导出，不创建新身份承接旧 Cookie。

先核对用户的发布授权、账号、视频最终版本、标题简介、标签、封面、可见范围与时间。默认预览；已有对应动作授权时加 `--confirm` 执行。不要额外重复征求已有授权。需要核对已确认的视频成品时传 `--video-approval`。

```bash
youtube-publish publish --account default --source-folder /绝对路径/youtube/outputs/作品 --video /绝对路径/final.mp4 --title '标题' --text '简介' --visibility private
youtube-publish publish --account default --source-folder /绝对路径/youtube/outputs/作品 --video /绝对路径/final.mp4 --title '标题' --text '简介' --visibility private --confirm
youtube-publish methods
youtube-publish --help
youtube-publish delete 'https://www.youtube.com/watch?v=视频ID' --account default
```

执行发布时使用与预览相同的作品目录和参数。每个 `--tag` 提供一个标签；`--cover` 接受本地图片，频道须先开通自定义封面。`--schedule` 使用含时区的未来 ISO 时间，先建成私享，按计划转公开。未设置定时时可见范围为 `public` 或 `private`，默认 `public`。媒体使用现有本地文件，不自动改剪成片。AI 声明未接入；任务要求平台 AI 声明时交用户在 Studio 完成，不能宣称脚本已设置。

登录、上传与会话在客户端完成，账号鉴权继续使用 Relay；Xiaobei Browser 页面运行 Google 提供的网页环境校验。`check` 只验证账号登录，返回 `authentication_only:true`、`upload_permission:unknown`，不代表 Studio 已发放发布操作凭据。API 自动上传仍有未解决的兼容限制，不能承诺无人干预完成。分别报告账号登录、API 自动上传、Studio 网页发布与结案入库的真实结果；网页已发布时，不要把自动上传未完成概括为整次发布失败。人工验证码或重新输入密码按页面实际要求交用户完成，不自动求解、不切账号或出口重试。

浏览器与 API 使用相同出口和已导出的 UA。专属窗口正被其他任务或登录流程使用时等待，不接管、关闭或切换已有窗口。发布在原 profile 中以无头模式启动自有任务并持有 lease，完成后关闭本任务启动的 session，保留 profile 和登录态。

`STUDIO_ACTION_REQUIRED` 表示发布 API 没有取得操作凭据，不表示网页一定要求密码。工具在提交前停止，保存 `state:awaiting_studio` 收据和 `studio-upload.youtube.json` 清单，尝试在原 profile 打开有头 Studio；已有窗口只核对身份，不导航或关闭。仅在返回 `browser_status:ready` 时告知窗口就绪。打开失败时用 `youtube-hunter login` 恢复原窗口。交用户在 Studio 按清单选择原视频并完成设置；必须将默认文件名标题改为清单中的正式标题，核对简介、标签、封面、公开范围、定时和所需 AI 声明。此路径由用户完成网页上传，工具不会自动点击发布。

当 `check` 已通过、原 Studio 窗口也能正常发布，而回执为 `awaiting_studio` / `STUDIO_ACTION_REQUIRED` / `submission_attempted:false` 时，按自动上传接口兼容限制继续上述交接流程。底层诊断中的 `RISK_CONTROL` 不能单独证明账号被风控、认证失败、没有发布权限或必须重新输入密码；缺少操作凭据的原因仍未确认，不擅自归因为平台封禁或已确认的上游缺陷。不要仅为该状态反复登录、导出、重跑上传或更换浏览器/出口；等待后续兼容修订后再验收自动上传。只有明确出现登录过期、身份不符或页面验证要求时，才处理对应问题。

✅ 向用户说明：“账号登录正常；命令行自动上传未完成，已转原 Studio 窗口继续。网页发布完成后核对真实链接并补录结果。”

❌ 不要说明：“账号被风控，必须重新认证才能发布”，或在未取得视频 ID、仍等待 Studio 时宣称“已自动上传成功”。

Studio 重渲染时，每次操作使用刚取得的 snapshot ref；遇 `STALE_REF` 重新读取再核对目标，不复用旧 ref，也不自动重试发布或删除点击。snapshot 仅对读取过程的重渲染竞态有界重取，不能保证下一次点击时 ref 仍有效。

`publish-result.youtube.json` 保存提交结果。创建请求无确定结果时先用 `youtube-engagement list` 或 Studio 核对，禁止删收据、换目录或自动重发。已返回 ID 而封面/标签/定时设置失败时，按该 ID 补设置，不重新上传；重复执行同目录保留并返回原结果。收据已有结果但记录入库失败时，重跑只补记录。

用户确认已在 Studio 完成发布或补齐设置后，用真实作品链接结案：

```bash
youtube-publish reconcile --source-folder /绝对路径/youtube/outputs/作品 --publish-url 'https://www.youtube.com/shorts/视频ID' --visibility public --publish-date 2026-12-27 --account default --confirm
```

`reconcile` 自动从仍在运行的原专属有头窗口重新导出完整 Cookie 并在线核验，再读取作品核对 ID、频道和真实标题，归档旧失败收据，写入 `manual_studio_publish` 结果并 upsert 发布记录；不上传或删除视频。窗口未运行时使用已保存会话，失效则先通过 `youtube-hunter login/export` 恢复后再结案。日期须是作品实际发布日期，省略时沿用原收据日期。`--visibility` 填已在 Studio 核对的当前 public/private 范围；计划尚未执行的作品填 private，不把计划时间当成实际发布日期。别的频道、不同视频 ID 或归属不明时停止，保留原收据。入库失败仍保留已确认的视频 ID，重跑结案只补本地结果。

浏览器操作可能轮换 Cookie；手工 Studio 操作后先结案或重新执行 `youtube-hunter export`，再做登录态 fetch/取数。公开内容可显式 `youtube-hunter --account guest fetch '作品链接'`，不自动切换账号来掩盖登录过期。`--account` 可放在子命令前后；`--help` 返回用法与发布字段，`methods` 返回平台接口字段。

返回 `created=true` 表示视频记录已创建；公开处理、可播放状态仍可能未知，不能向用户报告已公开可播。私享视频与定时作品分别说明实际范围和计划时间。删除只有在用户明确授权对应视频后加 `--confirm`，删除请求结果未知时先在 Studio 核查，不能自动重试。删除不会清理历史发布记录。
