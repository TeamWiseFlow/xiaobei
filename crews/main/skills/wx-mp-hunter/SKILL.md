---
name: wx-mp-hunter
description: 读取用户提供的微信公众号文章、主页、专题页或合集链接。文章使用 fetch 获取正文和图片；mp/homepage 或 mp/appmsgalbum 使用 homepage 提取页面内的文章链接。不支持按公众号名搜索或获取发布列表。
metadata:
  openclaw:
    emoji: 📰
    requires:
      bins:
        - python3
---

# 微信公众号链接读取

只接受用户提供的 `mp.weixin.qq.com` 文章、主页、专题页或合集链接。仅有公众号名称、别名或微信号时，请用户补充链接；不搜索账号、不读取本机微信数据、不监听聊天消息。

所有操作通过 PATH wrapper `wx-mp-hunter` 执行。等待命令返回 JSON 后再处理结果，不预设成功或编造缺失内容。文章正文通过 HTTP 获取，主页与合集通过 Camoufox 临时会话读取；均不需要公众号后台登录态。

不支持视频号、评论或互动指标。本人已发布作品数据由 `expert-wx-mp` 的 `wx-mp-engagement` 获取。

## fetch — 获取文章全文

```bash
wx-mp-hunter fetch <url> [--html] [--download-images] [--download-cover] [--output-dir <dir>]
```

| Option | Description |
|--------|-------------|
| `url` | 文章链接（`mp.weixin.qq.com`，长链或短链均可） |
| `--html` | 同时返回正文原始 HTML |
| `--download-images` | 把正文图片下载到本地，`content_markdown` 中的图片 URL 替换为本地相对路径 |
| `--download-cover` | 下载文章分享封面到 `<output-dir>/covers/<hash>.<ext>`，输出 `cover_url` 与 `cover_local_path` |
| `--output-dir <dir>` | 图片下载目标目录（配合 `--download-images`；默认当前目录） |

输出示例：
```json
{
  "ok": true,
  "url": "https://mp.weixin.qq.com/s/xxxxx",
  "title": "文章标题",
  "author": "公众号名称",
  "publish_time": "2024-03-10",
  "content_text": "正文纯文本内容...",
  "content_markdown": "段落文字……\n\n![](https://mmbiz.qpic.cn/mmbiz_jpg/xxxxx/0?wx_fmt=jpeg)\n\n继续文字……**加粗**……",
  "images": [
    "https://mmbiz.qpic.cn/mmbiz_jpg/xxxxx/0?wx_fmt=jpeg",
    "https://mmbiz.qpic.cn/mmbiz_png/xxxxx/0?wx_fmt=png"
  ],
  "cover_url": "https://mmbiz.qpic.cn/mmbiz_jpg/xxxxx/0?wx_fmt=jpeg",
  "cover_local_path": ""
}
```

| 字段 | 说明 |
|------|------|
| `content_text` | 纯文本正文（去除所有 HTML 标签） |
| `content_markdown` | Markdown 格式正文，图片以内联 `![](url)` 放在原文位置，保留加粗/斜体/链接；`--download-images` 时 URL 替换为 `images/<hash>.<ext>` 本地相对路径 |
| `images` | 正文所有图片 CDN 链接（从 `data-src` 解析） |
| `cover_url` | 文章分享封面 URL，优先来自 `og:image`，兜底 `twitter:image` / `msg_cdn_url` |
| `cover_local_path` | 仅使用 `--download-cover` 且下载成功时存在，指向本地封面文件 |

`fetch` 优先读取分享卡片的 `og:title`；对应字段为空时才回退到页面中的 `h1`。`publish_time` 依次从页面日期、JS 时间戳、`og:article:published_time` / `article:published_time` 和正文日期提取；页面未提供时可能为空。

### 图片本地化

加 `--download-images --output-dir <dir>` 后，脚本并发下载（默认 4 并发、单图 ≤5MB、总量 ≤100MB）到 `<dir>/images/<hash>.<ext>`，并把 `content_markdown` 里的图片 URL 替换为本地相对路径，便于离线阅读 / 二次加工 / 转存。

```
wx-mp-hunter fetch <url> --html --download-images --output-dir ./article-out
```

### 封面下载

加 `--download-cover --output-dir <dir>` 后，脚本下载分享封面到 `<dir>/covers/<hash>.<ext>`，并在 JSON 中输出 `cover_url`、`cover_local_path`、`cover_download_ok`。该路径可传给 `wechat-style-profiler report --cover-image` 做视觉 DNA 分析。

```
wx-mp-hunter fetch <url> --download-cover --output-dir ./article-out
```

---

## homepage — 获取主页、专题页或合集内的文章链接

```bash
wx-mp-hunter homepage <url>
```

`url` 必须是用户提供的 `mp.weixin.qq.com/mp/homepage` 或 `mp.weixin.qq.com/mp/appmsgalbum` 链接，支持 HTTP / HTTPS。脚本通过临时浏览器会话打开页面，滚动加载并合并分类，按 URL 去重后返回 `links`（每项含 `title`、`url`）、`categories`、`total` 和 `session`。

`homepage` 只返回目录链接，不代表已取得全部文章正文。需要正文时按 `fetch` 说明读取目录内的文章；先验证一篇样本，后续每篇间隔 1–2 秒，连续失败 3 篇时停止并报告。目录数量不足时说明实际覆盖范围，不将目录采集称为账号完整历史。

## 失败处理

- 输入不是上述微信文章或目录链接时，停止并请用户提供有效链接。
- 遇到环境验证、登录或验证码页面时停止并交用户处理，不尝试绕过，也不切换到微信客户端读取。
- 文章被删除、付费不可读、私有或正文缺失时说明原因；批量处理时记录失败项，不编造全文。
- 图片或封面下载失败时保留正文与原始来源，说明缺失；需要封面分析时请用户补充图片。
