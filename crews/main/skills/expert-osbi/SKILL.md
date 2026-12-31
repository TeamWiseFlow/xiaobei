---
name: expert-osbi
description: 通过 OSBI-Net 持续监控开放信源、积累信息、发掘线索和识别风险。启用前先安装 OSBI Client，并将 osbi-manage、osbi-query 接入本包 tools 目录；按对应技能管理采集、查询证据与分析实体关系。
metadata:
  openclaw:
    emoji: 🔎
---

# 开源商业智能（OSBI）

## 启用与安装

先按 [OSBI Client 安装手册](https://github.com/TeamWiseFlow/osbi-net/blob/dev/client/README.zh-CN.md#安装与启动) 安装并启动客户端，按目标系统和网络环境选择安装路线。客户端独立管理运行环境与依赖，不将其依赖加入小贝的共享环境。

默认快捷安装的程序目录为 `~/osbi-client`，并将 `osbi-manage`、`osbi-query` 两个技能安装到 `~/.dsh/skills/`。将这两个**完整目录**复制或软链到本 SKILL.md 所在目录的 `tools/` 下：

```text
expert-osbi/
  SKILL.md
  tools/
    osbi-manage/SKILL.md
    osbi-query/SKILL.md
```

也可从默认发行包的 `~/osbi-client/current/client/skills/` 或 OSBI-Net 源码的 `client/skills/` 取得这两个目录；自定义安装根目录时使用实际路径。升级客户端后同步更新复制的技能目录，软链应指向持续有效的安装位置。

准备共享 OSBI Server 的地址与节点 Key，读取 `osbi-manage` 配置连接。保持客户端 backend 常驻；小贝通过客户端已有的 MCP 或 CLI 接口操作，接口接入方式遵循客户端手册。默认发行包的 CLI 为 `~/osbi-client/current/.venv/bin/osbi-client`，不在小贝中重复实现采集、调度或存储。

## 使用

- 配置连接、信源、采集计划、浏览器流程与定时报告，读取 [osbi-manage](tools/osbi-manage/SKILL.md)。
- 查询实体、关系和原文证据，准备简报与研究报告，读取 [osbi-query](tools/osbi-query/SKILL.md)。
- 分析结论附原始来源，区分事实与推断；潜客筛选、互动和联络交 `expert-bd`，融资推进交 `expert-ir`。
