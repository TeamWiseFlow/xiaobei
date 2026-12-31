#!/usr/bin/env node
/**
 * collect-theme-sources.js — collect WeChat article HTML samples for theme generation.
 */

import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { access, mkdir, open, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const DEFAULT_OUTPUT = "wenyan-theme-sources.json";
const DEFAULT_COUNT = 10;

function printJson(data) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function fail(message, code = 1) {
  printJson({ ok: false, error: message });
  process.exit(code);
}

function usage() {
  process.stdout.write([
    "Usage:",
    "  generate-wenyan-theme --url <微信文章或主页/合集链接> [--count 10] [--output file]",
    "",
    "--count 限制主页/合集的文章样本数，按页面顺序采样；文章链接只获取一篇。",
    "--output 使用工作区内相对 .json 路径，如 wx_mp/wenyan-theme/sources.json。",
    "仅有公众号名称时请用户补充文章、主页或合集链接。",
  ].join("\n") + "\n");
}

function findExecutableOnPathSync(name) {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      const info = statSync(candidate);
      if (!info.isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here; keep scanning.
    }
  }
  return null;
}

// wx-mp-hunter wrapper resolution (D21 convention):
// 1. Prefer the PATH-exposed wrapper (~/.openclaw/bin/wx-mp-hunter, equivalent to
//    `command -v wx-mp-hunter`), so callers never depend on where this tool lives.
// 2. Fall back to probing sibling skills: walk up from this script's directory
//    looking for a wx-mp-hunter skill dir (top-level <skill>.sh wrapper per D21,
//    legacy scripts/wx-mp-hunter.sh as a compat candidate).
function candidateWxHunterPaths() {
  const candidates = [];
  let dir = dirname(fileURLToPath(import.meta.url));
  while (true) {
    // D21 layout: <skills_root>/wx-mp-hunter/wx-mp-hunter.sh
    candidates.push(join(dir, "wx-mp-hunter", "wx-mp-hunter.sh"));
    // Legacy pre-D21 layout: <skills_root>/wx-mp-hunter/scripts/wx-mp-hunter.sh
    candidates.push(join(dir, "wx-mp-hunter", "scripts", "wx-mp-hunter.sh"));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Belt-and-braces: D21 exposes wrappers at ~/.openclaw/bin even if PATH lacks it.
  candidates.push(join(homedir(), ".openclaw", "bin", "wx-mp-hunter"));
  return candidates;
}

async function resolveWxHunterPath() {
  const onPath = findExecutableOnPathSync("wx-mp-hunter");
  if (onPath) return { path: onPath, via: "PATH" };
  for (const candidate of candidateWxHunterPaths()) {
    const info = await stat(candidate).catch(() => null);
    if (!info?.isFile()) continue;
    const executable = await access(candidate, constants.X_OK).then(
      () => true,
      () => false
    );
    if (executable) return { path: candidate, via: "probe" };
  }
  return null;
}

function wechatUrl(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.hostname !== "mp.weixin.qq.com"
        || url.username || url.password || url.port) return null;
    let mode;
    if (url.pathname === "/s" || url.pathname.startsWith("/s/")) mode = "url";
    else if (["/mp/homepage", "/mp/appmsgalbum"].includes(url.pathname)) mode = "homepage";
    else return null;
    url.protocol = "https:";
    return { url: url.toString(), mode };
  } catch {
    return null;
  }
}

function parseArgs() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    usage();
    process.exit(0);
  }
  const flags = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!["--url", "--count", "--output"].includes(flag)) fail(`不支持的参数: ${flag}；请提供 --url 文章或主页/合集链接`);
    if (flags.has(flag)) fail(`参数重复: ${flag}`);
    const value = args[i + 1];
    if (!value || value.startsWith("--")) fail(`参数缺少值: ${flag}`);
    flags.set(flag, value);
  }
  const input = wechatUrl(flags.get("--url") ?? "");
  if (!input) fail("--url 必须是 mp.weixin.qq.com 的文章、主页或合集链接");
  const rawCount = flags.get("--count") ?? String(DEFAULT_COUNT);
  const count = Number(rawCount);
  if (!/^[1-9]\d*$/.test(rawCount) || !Number.isSafeInteger(count)) fail("--count 必须为正整数");
  return { ...input, count, output: flags.get("--output") ?? DEFAULT_OUTPUT };
}

async function assertExecutableFile(filePath, label) {
  const info = await stat(filePath).catch(() => null);
  if (!info) fail(`找不到 ${label}: ${filePath}`);
  if (!info.isFile()) fail(`${label} 不是文件: ${filePath}`);
  await access(filePath, constants.X_OK).catch(() => fail(`${label} 不可执行: ${filePath}`));
}

function workspaceOutputPath(filePath) {
  if (!filePath.endsWith(".json")) fail("--output 必须使用 .json 后缀");
  if (filePath.startsWith(sep)) {
    fail("--output 不能是绝对路径");
  }
  // 允许工作区内的相对路径（可含子目录，如 wx_mp/wenyan-theme/sources.json），禁止 .. 上跳。
  const cwd = resolve(process.cwd());
  const absolute = resolve(cwd, filePath);
  const relativePrefix = `${cwd}${sep}`;
  if (absolute === cwd || !absolute.startsWith(relativePrefix)) {
    fail("--output 必须位于当前工作目录内（可含子目录，禁止 .. 上跳或绝对路径）");
  }
  return absolute;
}

function runJson(command, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      let parsed = null;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        rejectPromise(new Error(`命令输出不是 JSON: ${basename(command)} ${args.join(" ")}\n${stderr || stdout}`));
        return;
      }

      if (code !== 0 || parsed?.ok === false) {
        const error = String(parsed.error ?? stderr ?? `命令失败，退出码 ${code}`);
        rejectPromise(new Error(error));
        return;
      }
      resolvePromise(parsed);
    });
  });
}

async function fetchArticleHtml(wxHunter, article) {
  const data = await runJson(wxHunter, ["fetch", article.link, "--html"]);
  return {
    ...article,
    title: String(data.title ?? article.title),
    author: String(data.author ?? article.author),
    publish_time: String(data.publish_time ?? ""),
    content_text: String(data.content_text ?? ""),
    content_html: String(data.content_html ?? ""),
  };
}

async function writeOutput(filePath, data) {
  const absolute = workspaceOutputPath(filePath);
  await mkdir(dirname(absolute), { recursive: true });
  const file = await open(absolute, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600).catch(
    (error) => {
      throw new Error(`无法安全写入输出文件: ${error instanceof Error ? error.message : String(error)}`);
    }
  );
  try {
    await file.writeFile(`${JSON.stringify(data, null, 2)}\n`, "utf-8");
  } finally {
    await file.close();
  }
  return absolute;
}

async function collectByUrl(options) {
  const sample = await fetchArticleHtml(options.wxHunter, {
    title: "",
    link: options.url,
    digest: "",
    author: "",
    create_time: null,
    item_show_type: 0,
    is_deleted: false,
  });
  const output = await writeOutput(options.output, {
    mode: "url",
    source_url: options.url,
    collected_at: new Date().toISOString(),
    articles: [sample],
  });
  printJson({ ok: true, mode: "url", output, count: 1, articles: [{ title: sample.title, link: sample.link }] });
}

async function collectByHomepage(options) {
  const directory = await runJson(options.wxHunter, ["homepage", options.url]);
  const seen = new Set();
  const candidates = [];
  for (const item of Array.isArray(directory.links) ? directory.links : []) {
    const article = wechatUrl(String(item.url ?? ""));
    if (!article || article.mode !== "url" || seen.has(article.url)) continue;
    seen.add(article.url);
    candidates.push({ title: String(item.title ?? ""), link: article.url, author: "" });
    if (candidates.length >= options.count) break;
  }
  if (candidates.length === 0) fail("用户提供的主页/合集中没有可读取的文章链接");
  const samples = [];
  for (const article of candidates) {
    if (samples.length > 0) await delay(1000);
    samples.push(await fetchArticleHtml(options.wxHunter, article));
  }
  const output = await writeOutput(options.output, {
    mode: "homepage",
    source_url: options.url,
    collected_at: new Date().toISOString(),
    sample_limit: options.count,
    articles: samples,
  });
  printJson({
    ok: true,
    mode: "homepage",
    output,
    count: samples.length,
    articles: samples.map((item) => ({ title: item.title, link: item.link, publish_time: item.publish_time })),
  });
}

async function main() {
  const options = parseArgs();
  workspaceOutputPath(options.output);
  const wxHunter = await resolveWxHunterPath();
  if (!wxHunter) {
    fail(
      `找不到 wx-mp-hunter wrapper（PATH 及候选路径均未命中；已探测:\n${candidateWxHunterPaths().map((item) => `  - ${item}`).join("\n")}`
    );
  }
  options.wxHunter = wxHunter.path;
  await assertExecutableFile(options.wxHunter, "wx-mp-hunter wrapper");

  if (options.mode === "url") {
    await collectByUrl(options);
    return;
  }
  await collectByHomepage(options);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  fail(message);
});
