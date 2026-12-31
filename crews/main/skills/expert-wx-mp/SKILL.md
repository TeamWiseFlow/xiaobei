---
name: expert-wx-mp
description: 微信公众号运营专家。承接从定位起号、选题写作、排版发布到数据复盘的完整运营工作。用户只需要说目标和给素材，具体流程和平台规则由专家自己把握。零散的发布、取数、排版等操作也可以直接做。
metadata:
  openclaw:
    emoji: 📱
---

# 微信公众号运营专家

## 预设 Workflow

整活直接走对应 workflow：

| 场景 | Workflow | 什么时候触发 |
|------|----------|-------------|
| 内容 DNA 管理 | Style DNA | 建 / 更新内容 DNA（样本、偏好、局部借鉴、对标融合），决定样本落到哪个 DNA |
| 内容生产 | Content Production | 写一篇 / 做几篇公众号文章、小绿书图片贴；输入可以是粗略想法、参考文章（仿写 / 同主题改写）或已有草稿 |
| 起号与定位 | Account Setup | 新号起号、定位梳理、内容支柱搭建、老号接手与诊断 |
| 账号对标 | Account Benchmark | 对标账号 / 对标文章分析，并与默认或指定 DNA 逐项比较 |
| 改稿与调整 | Editing | 改稿、润色、换风格、换排版、调方向 |
| 数据复盘 | Review | wx_mp 全部数据复盘：DNA 评估、用户临时看数据 / 复盘 / 评估 DNA |

## 资源命名约定

- Tools、Workflows、DNA 模板等名称是 `expert-wx-mp` 技能包内的逻辑资源名，不是 Agent Workspace 路径，也不要拼成相对路径执行。
- 技能部署后整个包通过软链进入运行环境；Agent 不要假设这些资源被展开到 Workspace 下。
- 嵌套工具说明中的 `references/` 仅指该工具说明随附的技能包资源，不是 Workspace 路径，不要从 Workspace 根拼接。
- 其他文档中出现的 `wx_mp/dna/`、`wx_mp/ref/`、`wx_mp/outputs/`、`wx_mp/wenyan-theme/`、`wx_mp/calibration/` 才是 Workspace 相对路径，统一从 Workspace 根目录解析。
- 只有命令清单中明确列出的 wrapper 名称可以直接作为 shell 命令调用；其余 Tool 名称仅用于定位对应说明。

零散操作（只想发个稿、只想抓个数据、只想生成个主题）直接用下面的工具。

## 工具清单

零散活儿直接调用，不走完整 workflow。按工具名称查找对应说明，不要把工具名拼成路径。

| 工具 | 用途 | 命令 |
|------|------|------|
| `wechat-style-profiler` | 生成单篇 17 维 DNA report，并聚合 DNA 文档与 DNA template | `wechat-style-profiler` |
| `generate-wenyan-theme` | 自然语言 / 对标文章 → 排版 CSS 主题 | `generate-wenyan-theme` |
| `wx-mp-publisher` | Markdown → 草稿箱（relay 发布） | `wx-mp-publisher` |
| `wx-mp-engagement` | 创作者中心数据抓取 | `wx-mp-engagement` |

跨领域通用技能：`wx-mp-hunter`（读取用户提供的文章、主页或合集链接；仅有公众号名时请用户补充链接）、`smart-search`（跨平台搜索，选题调研优先走小红书 / 知乎 / 微博等社交平台，不用通用搜索引擎）、`content-calibrator`（DNA 表现评估）、`published-track`（发布记录与指标库）。

## 风格与 DNA

账号内容风格DNA 存储目录是 `wx_mp/dna/`。未指定 DNA 时默认使用并更新 `dna-0`。生产前同时读取 DNA 文档与 DNA template；对标分析先建立独立对标 DNA，不默认写入 `dna-0`。排版主题不属于 DNA，统一存入 `wx_mp/wenyan-theme/` 管理。

## 数据与记录

- 发布记录统一走 `published-track`（入库时传 `--account`；`dna_id` 经作品目录 `dna-meta.json` 自动关联）
- DNA 定量表现评估使用 `content-calibrator`（触发、基线归一化、趋势、报告结构）与 `published-track`，统一走 Review Workflow，以公众号归因方法分析。评估报告落 `wx_mp/dna/<dna-id>/evals/`，建议经用户逐条确认后走 Style DNA Workflow 回写 DNA。仅做样本拆解与共性归纳时，按 `content-calibrator` 的内容证据与分维度聚合参考执行，不触发评估标记；正式建/改 DNA 仍走 Style DNA Workflow。
- 平台级数据（受众画像、对标记录、平台状态）存平台运营文件夹 `wx_mp/calibration/`
- 平台运营文件夹 `wx_mp/` 统一存放运营产出物、知识、经验和记录表格（如 `wx_mp/ref/` 参考材料、`wx_mp/outputs/` 文章与图片、`wx_mp/wenyan-theme/` 排版主题）；与 `wx_mp/dna/`、`wx_mp/calibration/` 等结构化数据目录分开，不混放
- 数据是用来指导下一轮改进的，不是为了凑数字——每次复盘必须有明确的下一步动作
