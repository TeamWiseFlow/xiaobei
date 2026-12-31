> 🎉 5.8.4 已发布· 5.8 系列最终版本。基于 OpenClaw 2026.10 LTS，完善多平台运营、音视频制作和 Windows 兼容性。

# 小贝（xiaobei）

小贝（xiaobei）是为OPC/中小微企业量身打造的自媒体获客智能体，底层架构基于 [openclaw](https://github.com/openclaw/openclaw)，目前它能帮你：

- 视频生成与多平台分发（支持视频号、抖音、小红书、快手、TikTok、微博、Twitter/X、YouTube）
- 低成本口播视频制作：幻灯片、剪纸动画、操作录屏 B-roll，支持自定义音色、数字人小窗与字级字幕
- 社媒互动：按平台支持评论回复、点赞、收藏、关注与直播文字互动
- 客户私信与邮件联络：支持抖音、小红书私信、TikTok 已有会话私信，以及邮件收发、来信阅读和附件下载
- 微信朋友圈内容发布（通过企业微信接口）
- 爆款视频下载分析、仿写与再创作（支持抖音、小红书、快手、TikTok、Twitter/X、微博、YouTube，结合画面、转写、声音理解与响度分析）
- 微信公众号文章写作、排版与推送
- 小红书/小绿书图文创作与发布
- 带字封面海报、定制配音、音效与环境音生成，支持配乐检索与选用
- 已发布作品指标跟踪、定时取数与内容 DNA 复盘
- 7*24 小时智能客服（售前接待）
- 通过社交媒体寻找潜在客户，查询小红书蒲公英达人合作与千帆分销商资料
- 信息搜集与市场调研：支持小红书、抖音、微博、知乎、快手、TikTok、Twitter/X、YouTube、LinkedIn、新闻、政务、财经、学术、购物、GitHub 等信源
- Reddit 内容运营（实验）：搜索与社区动态、帖子和评论元数据读取、文本帖发布、评论回复及投票收藏
- 持续情报与竞对监控：可接入 OSBI-Net，按需独立部署 OSBI Client，积累信息、发掘线索和追溯原文证据
- "四声分析"法战略研判与讨论
- 产品deck、ppt制作，投资/IR 材料准备
- 网站设计与制作、ICP 备案等材料辅助
- ……

你只需通过手机上的微信与小贝沟通，即可下达任务、跟进进度和接收结果！（同时支持飞书、企业微信）

<img width="960" src="assets/feature1.jpg" />

<img width="960" src="assets/feature2.jpg" />

xiaobei 由Wiseflow (原AI首席情报官）作者 bigbrother666sh 开发。

官网：[openclaw-for-business.com](https://openclaw-for-business.com/)

---

## 🚀 为什么选择小贝

**① 🎯 全流程：从选题到复盘，老板不烧心**
市面上大部分工具，把内容生成出来就算完事——发还得你手动发，数据还得你自己导。而小贝从选题、创作、发布，到已发布作品的数据采集、复盘，整条链路都能自己完成，你只需要在微信上动动嘴就行。

**② 🧠 专业：各平台的获客型运营专家**
小贝是各平台的获客型运营专家：它不仅内置了平台发布、数据获取的能力，更内置了平台规则、爆款结构、获客打法等运营知识，还支持按需寻找同赛道爆款账号进行“DNA级”复刻，并能在运营中根据数据持续进化自己的“风格DNA”。

**③ 🛡️ 安全：不封号、不限流**
账号是资产，封一次就归零。很多自动化工具靠模拟点击硬闯风控，账号说没就没。而小贝自研 xiaobei-browser 内核，配合各平台专属处理链路——真人操作节奏、身份隔离、风控规避。别人赌运气，我们做工程。

**④ 💰 省钱：开源免费，增值服务按需选择**
招人做？一个自媒体运营月薪 6000-10000，多平台运营至少要 2-3 人，还得管社保、带教，并随时有流失风险。而小贝是开源软件，软件本身永久免费，主机和模型服务按需开通。即使选择 VIPClub 增值服务，一年也只需 188 元——不到一个员工一天的工资。

### vipclub 会员真实使用反馈

<img width="960" src="assets/vip-memo.jpg" />

如果你的主要应用场景并非自媒体运营，而是从开放信源中持续监控外部动态，以积累信息、发掘线索或识别风险，欢迎使用我们团队开发的 [OSBI-Net](https://github.com/TeamWiseFlow/osbi-net)：它与小贝共用 xiaobei-browser 浏览器栈，并提供本体论引擎，将多源信息提取为实体、事件与关系，构建可追溯原文证据的共享情报图谱。

你也可以安装小贝（xiaobei）并让xiaobei使用内置的 `expert-osbi` 技能帮你部署并使用 OSBI-Net。（OSBI-Net另外已原生适配deepseek harness)

---

## 🌟 快速开始

### 0. 准备 API Key

推荐开通 [阿里云百炼「Token Plan」套餐](https://www.aliyun.com/benefit/ai/aistar?clubBiz=subTask..12766005..10274..)，并准备好 API Key。

> 💡 **套餐选择**：前期试水可选 **Lite 版 39 元/月**(部分账号优惠后可能为 19.9 元)；正常使用建议 **Standard 版 139 元/月**。

> 阿里云百炼token plan同时包含xiaobei所需要的思考模型、图片生成模型、视频生成模型、语音识别模型和语音合成模型。
> xiaobei也支持火山云、DeepSeek 等其他供应商的套餐，可在完成安装后参考供应商的说明文档更改对应配置；我们的一键安装脚本仅按阿里云百炼配置。

### 1. 选择主机并部署

推荐找一台能够 **7×24 小时开机、专供 xiaobei 使用**的主机，尽量不要在上面存放无关的个人隐私或机密文件，也不要安装其他软件。

**推荐使用 Ubuntu 22.04 及以上版本**，也支持 macOS 和 Windows。主机配置建议如下：

| 项目 | 最低要求 | 推荐配置 |
|------|---------|---------|
| CPU | 2 核 | 4 核及以上 |
| 内存 | 8 GB | 16 GB |
| 可用硬盘 | 40 GB | 120 GB |
| 带宽 | 10 Mbps | — |

#### 方案一：用星辰智能体的免费云电脑快速体验

如果你是技术小白，或只是想先低成本了解 xiaobei，可以使用天翼云 [Agent 星辰超级智能体](https://ta.teleai.com.cn)。目前注册就送一台 **4 核 8 GB 云电脑**（具体赠送权益以平台页面为准），**无需下载客户端，直接使用网页版即可**。

1. 打开[星辰智能体官网](https://ta.teleai.com.cn)，点击右上角“在线使用”。
2. 任意手机号注册（电信、移动、联通）
3. 启动时选择“专属云电脑”（可能需要等待数分钟）
4. 把下面一段话发给智能体：
> 帮我把这个项目安装到云电脑上：https://atomgit.com/wiseflow/xiaobei

默认权限选择：`全自动执行`，模型选择：`Qwen4-Max` 或者 `Deepseek-V4.1 Flash 1214` (注册赠送的额度足够完成安装以及一段时间的技术支持）

整个安装大约会持续1个小时左右（期间任务中断，发`继续`)

**注意**，这套方案仅适合快速体验，**不推荐用于长期生产运营**，主要有三个限制：

1. **云电脑会自动关机**：使用时请保持星辰智能体网页打开。遇到 xiaobei 不回复或连接不上，先重新打开或刷新星辰网页，让云电脑唤醒、重连后再检查。（同时建议让星辰智能体设置windows defender定向排除xiaobei相关进程和文件，以提高每次重启的速度）
2. **重连可能排队，智能体响应也有波动**：有时等待较长，尤其工作日白天高峰期，星辰智能体的回复可能不够稳定。目前赠送的积分通常足够完成安装和日常排障，无需另外购买星辰的 Token；但 **xiaobei 自身的大模型服务仍需单独开通，不能共享星辰智能体的模型额度**。
3. **无法指定机房和 IP 出口地域**：如果出口所在地与运营账号的常用区域不一致，可能影响账号权重或触发平台风控，使用我们的 OFB 中转服务也**无法**消除此类地域风险。

#### 方案二：用自己的主机长期运行

熟悉 xiaobei 后，推荐使用一台自己掌握、能够常开的电脑，便于长期维护，也能更好地掌握数据和账号环境。准备好主机后，运行下面的一键安装脚本。

*不想折腾？VIPClub 会员可付费开通一台预装最新版 xiaobei 的天翼云政企版云电脑（8C16G）：开通费 200 元（含首月），后续续费 100 元/月或 1000 元/年；每位会员可开通一台，仅限自用。详情咨询下方「掌柜」👇*

#### 一键安装

国内网络建议先设置 GitHub 下载代理，推荐 `https://ghfast.top/`，备选 `https://gh-proxy.org/`，任选一个即可；下面以 `ghfast.top` 为例。

**macOS / Linux：**

```bash
export XIAOBEI_GITHUB_PROXY="https://ghfast.top/"
bash -c "$(curl -fsSL https://raw.atomgit.com/wiseflow/xiaobei/raw/master/scripts/install-atomgit.sh)"
```

**Windows：** 请先安装 [Git Bash](https://git-scm.com/)，打开 Windows「开发者模式」，再以管理员身份打开 PowerShell 执行：

```powershell
$env:XIAOBEI_GITHUB_PROXY="https://ghfast.top/"
irm https://raw.atomgit.com/wiseflow/xiaobei/raw/master/scripts/install-atomgit.ps1 | iex
```

安装过程中提示输入 API Key 时，填入第 0 步准备的百炼 API Key。

<details>
<summary>可直接访问 GitHub 时使用这组安装命令</summary>

**macOS / Linux：**

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/TeamWiseFlow/xiaobei/master/scripts/install.sh)"
```

**Windows PowerShell：**

```powershell
irm https://raw.githubusercontent.com/TeamWiseFlow/xiaobei/master/scripts/install.ps1 | iex
```

</details>

### 2. 连接微信

安装完成后，脚本会显示微信绑定二维码。用手机微信扫码并确认，就可以通过微信与小贝沟通；使用星辰方案时，按星辰智能体的提示查看二维码。

连接后，先向小贝介绍你的业务、产品和目标客户，再告诉它你希望完成的任务。

使用中遇到问题，欢迎加入VIPCLUB，提供手把手教程，还有vipclub群（作者也在群里）

### OFB 中转服务

OFB 是小贝配套的官方自媒体平台中转服务，为小贝连接各个自媒体平台提供配套支持，帮助它稳定地执行内容获取、发布和互动等日常运营任务。

**日常使用中，大部分自媒体平台都需要使用 OFB 中转服务，以获得稳定的运营效果。** 如果你计划长期使用小贝运营自媒体账号，建议在连接微信后完成 OFB 服务开通与接入。

**获取 OFB 中转服务的方式就是加入小贝 [VIPClub](#vipclub)。** 会员有效期内可免费使用官方中转服务，加入后联系「掌柜」👇 领取专属 OFB key，提供给小贝，ta会自动完成配置。

### VIPClub

xiaobei 软件开源免费。希望获得更完整的安装和使用支持，可以加入 **小贝 VIPClub**（188 元/年）。

会员权益包括：

- **手把手知识库**：详细安装教程、上手指南、配置全案、高阶玩法与最佳实践；
- **官方 OFB 中转服务**：会员有效期内可免费使用官方中转服务（每个会员有效期内可领取一个OFB key，不可转让、不可共享）；
- **VIP 微信交流群**：交流安装、配置和运营经验，反馈问题，软件作者也在群中；
- **预装云电脑权益**：每个会员在会员有效期内可付费开通一台预装最新版 xiaobei 的天翼云政企版云电脑（8C16G）；
  > 开通费为 ￥200（含首月使用费），支持按月续费，续费为￥100（年付为￥1000）
- 会员可申请成为**服务代理商**，共享AI时代红利；
- 会员可申请**定制开发服务**

官方中转权益用于一套 xiaobei 系统，开通云电脑不额外增加中转授权。

感兴趣的话，扫码添加「掌柜的」企业微信，咨询 VIPClub 或预装云电脑 👇

<img width="360" alt="掌柜的企业微信" src="crews/main/ofb_contact.png" />

*⚠️ vipclub开通后不支持退款，如存在不当使用中转服务、发表不当言论等行为，Wiseflow 团队有权提前终止会员资格且不予退款。*

🌹 加入 vipclub 就是您对我们开源的最大支持！

---

## 你的小贝其实不是一个人，而是一支团队

小贝的背后其实是一支 AI 团队，他们有的为小贝提供运维支撑，有的扩增小贝的能力：

### AI 团队的自主协作

小贝团队成员之间可以自主完成协作，而无需用户介入，这也是为什么您只需要一个微信入口就可以完整使用所有功能的原因，这意味着：

Crew 遇到自己不能解决的问题：
  ```text
  1. ❌ 不会停止工作
  2. ❌ 不会喊用户帮忙 （这很傻，不是吗？）
  3. ✅ 自主调用合适的 subagent 协助
  4. ✅ 问题解决后继续原任务
  ```

工作流程：

  假设小贝正在处理内容发布任务，突然遇到 API 调用失败：
  ```text
  [xiaobei] 正在发布文章到微信公众号...
  [xiaobei] 发现错误：access_token expired
  [xiaobei] 判断：这是技术问题，调用 IT Engineer
    └── [it-engineer] 收到协助请求：access_token 过期
    └── [it-engineer] 分析原因：token 刷新机制异常
    └── [it-engineer] 执行修复：重新配置 token 刷新
    └── [it-engineer] 返回结果：问题已解决
  [xiaobei] 收到解决方案，继续发布文章
  [xiaobei] 任务完成
  ```
  用户视角：整个过程用户无感知，Agent 自主完成了问题排查和修复。

<img width="960" src="assets/crews_co_work.png" />

## 专业的AI客服无需其他的系统

小贝团队中已包含强大的 AI 客服（sales-cs），您无需再额外购买或部署其他系统。只需要对小贝说："我需要招募一名客服"即可。

小贝团队中的 sales-cs 不仅可以按照预设知识库进行精准回答，同时也具有极高的情商，懂得在回答客户问题的过程中步步为营的推进成交。对客户的诘难式提问，也能妥当应对。

<img width="960" src="assets/nb1.jpg" />

*如需让客户直接用微信添加AI客服，需要注册企业微信并租赁 awada lane*

*详询"掌柜"(xiaobei sales-cs同款）👆*

## 🦊 全新的浏览器栈

5.8.x 版本中我们基于[camoufox](https://github.com/daijro/camoufox) 构建了原生的小贝浏览器（`xiaobei-browser`），以独立插件形式接入 OpenClaw。

- **融入官方插件生态**：遵循 OpenClaw 官方插件管理体系，支持配置、启停与热重载，浏览器接入无需修改引擎源码。
- **强化反侦测能力**：相较openclaw自带的 Chrome/Chromium 自动化方案，提供内核级指纹保护与持久身份管理，更适合自媒体站点的自动化操作。
- **与技能体系协同**：为自媒体发布、内容获取、数据获取等技能提供统一的浏览器能力，并为后续 OSBI 信息提取与研究扩展提供基础。

架构、使用约定与后续规划见 [浏览器开发指南](docs/browser-architecture.md)。

## 目录结构

```
wiseflow/
├── openclaw/                     # OpenClaw 上游引擎（独立 clone）
├── openclaw.version              # 上游版本与 commit 锁定
├── browser/                      # 基于 Camoufox 的小贝浏览器
│   ├── plugin/                   # xiaobei_browser 工具与插件服务注册
│   ├── src/                      # 工具与 CLI 共用的浏览器运行时
│   ├── bridge/                   # Python 调用桥接
│   ├── openclaw.plugin.json      # 独立插件清单
│   └── assets.lock.json          # 浏览器、指纹模型等资产的版本与校验值
├── awada/                        # Awada 通信插件
├── crews/                        # Crew 模板与各自专属技能
│   ├── _template/                # 新 crew 的空白模板
│   ├── main/                     # 小贝：新媒体运营 / 创业伴侣
│   ├── it-engineer/              # IT 工程师：运维与排障
│   ├── content-producer/         # 内容制作者：视频与视觉生产
│   └── sales-cs/                 # 销售型客服：按需招募
├── skills/                       # 公共技能，如 browser-guide、smart-search
├── patches/                      # 当前仅保留 Gateway 构建相关源码补丁
│   ├── 009-gateway-build.patch
│   ├── 010-gateway-build-test.patch
│   └── apply.sh                  # 按锁定版本应用源码补丁
├── config-templates/             # OpenClaw 配置模板
│   └── openclaw.json             # 默认模型、插件、技能与工具配置
├── config/                       # 环境变量与服务环境模板
├── scripts/                      # 安装、升级与运维脚本，详见 scripts/README.md
│   ├── lib/                      # 脚本共享工具
│   ├── install.sh                # macOS / Linux 预构建安装与升级
│   ├── install-atomgit.sh         # 国内下载线路
│   ├── install.ps1               # Windows 安装入口（需 Git Bash）
│   ├── install-atomgit.ps1        # Windows 国内下载线路
│   ├── update.sh                 # 源码安装的升级入口
│   ├── apply-addons.sh           # 补丁、配置、技能、依赖与构建
│   ├── install-browser.mjs       # 浏览器安装与资产准备
│   ├── configure-browser-plugin.mjs # 浏览器插件配置迁移
│   └── setup-crew.sh             # Crew 工作区初始化与同步
├── bin/                          # OpenClaw 启动入口
├── docker/                       # 镜像、Compose 与容器入口
└── docs/                         # 使用与开发文档
```

预构建安装的程序默认位于 `~/xiaobei/`，安装包另附 `tools/` 中的 portable Node/pnpm。OpenClaw 配置、工作区与会话保存在 `~/.openclaw/`；浏览器资产、持久 profile 与运行登记默认保存在 `~/.camoufox-cli/`。程序与用户状态分开存放，安装器可用 `XIAOBEI_HOME` / `OPENCLAW_HOME` 调整程序与 OpenClaw 状态目录，浏览器状态目录可用 `XIAOBEI_BROWSER_HOME` 指定。

🌹 即日起为 xiaobei 开源版本贡献 PR（代码、文档、成功案例分享均欢迎），一经采纳，贡献者将获赠 **VIP Club 一年会员**！

## 🛡️ 许可协议

自 4.2 版本起，我们更新了开源许可协议，敬请查阅： [LICENSE](LICENSE)

## 📬 联系方式

有任何问题或建议，欢迎通过 [issue](https://github.com/TeamWiseFlow/xiaobei/issues) 留言。

商务合作（**开放定制开发与 OEM 合作，诚招代理**）请联系"掌柜的"👆，或访问官网：[openclaw-for-business.com](https://openclaw-for-business.com/pricing)。

## 🤝 xiaobei 5.8系列基于如下优秀的开源项目：

- openclaw(Your own personal AI assistant. Any OS. Any Platform. The lobster way. 🦞) https://github.com/openclaw/openclaw
- camoufox(🦊 Anti-detect browser, Firefox fork. SDK include) https://github.com/daijro/camoufox
- Feedparser（Parse feeds in Python） https://github.com/kurtmckee/feedparser
- SearXNG（a free internet metasearch engine which aggregates results from various search services and databases） https://github.com/searxng/searxng
- opencli（A CLI for social media & web platforms — smart-search skill 借鉴了其搜索 URL 模式与平台适配方案） https://github.com/jackwener/opencli
- 文颜(Markdown文章排版美化工具，支持微信公众号、今日头条、知乎等平台。) https://github.com/caol64/wenyan
- awesome-design-md（A curated collection of design systems in markdown format — Designer 内置设计系统库参考了此项目的设计系统结构） https://github.com/VoltAgent/awesome-design-md
- cheat-on-content（自媒体打分算法借鉴、取数方案借鉴） https://github.com/XBuilderLAB/cheat-on-content
- AutoClip（AI 视频智能切片系统 — `talking-head-cut` 技能的高光剪辑算法与工作流借鉴自此；`video-producer` 的 Stage 13b motion-audit 镜头抽帧打分思路亦借鉴其高光判定） https://github.com/zhouxiaoka/autoclip
- HyperFrames（HeyGen 开源的视频编排与渲染框架 — `deck-render` 和 `video-producer visual-render` 使用其本地渲染能力；视频流程的两道闸门也借鉴其编排方式） https://github.com/heygen-com/hyperframes
- html-video（nexu-io 的 HTML 视频渲染方案 — `video-producer` 的 Stage 10 静帧→成片渲染思路与素材组装约定参考自此） https://github.com/nexu-io/html-video
- ViMax（HKUDS 的视频生成框架 — `video-producer` 的机位一致性约束与素材 slot 规划借鉴其镜头规划策略） https://github.com/HKUDS/ViMax
- OpenMontage（calesthio 的开源蒙太奇剪辑方案 — `video-producer` 的 Stage 12 拼接成片+转场工作流借鉴其片段组装与节奏控制思路） https://github.com/calesthio/OpenMontage
- gbro-collage-broll（MIT — 半调纸拼贴 B-roll 方法论 — `expert-video` 的 Collage B-roll workflow 借鉴其隐喻设计、语义色场与视觉 QA；现由 awk-img-gen 提供独立纸片素材，HyperFrames 负责确定性组装，特殊生成式动作才调用 aigc-video-gen） https://github.com/pyang5166/gbro-collage-broll

## Citation

如果您在相关工作中参考或引用了本项目的部分或全部，请注明如下信息：

```
Author：Wiseflow Team
https://github.com/TeamWiseFlow/xiaobei
```

![star](https://atomgit.com/wiseflow/xiaobei/star/badge.svg) 国内托管地址：[https://atomgit.com/wiseflow/xiaobei](https://atomgit.com/wiseflow/xiaobei)

## 友情链接

[<img src="assets/atomgit.png" alt="atomgit" height="60">](https://gitcode.com/atomgit_atomcode)&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;[<img src="https://github.com/TeamWiseFlow/xiaobei/raw/4.x/docs/logos/SiliconFlow.png" alt="siliconflow" height="40">](https://cloud.siliconflow.cn/i/WNLYbBpi)
