import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { basename, join, resolve, extname } from 'node:path';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { schemaFor, validateArgs, xTextPreview } from './metadata.mjs';
import { videoTransportPolicy } from './weibo-video.mjs';
import { completePublication, matchWeiboVideo, creatorRecordId } from './publication.mjs';
import { xPublicationFailure } from './x-publication.mjs';
import { downloadYoutube } from './youtube-download.mjs';
import { youtubePublicationFailure, youtubePublicationFlags } from './youtube-publication.mjs';
import { reconcileYoutube } from './youtube-reconcile.mjs';
import { canonical, platforms, stateHome, emit, PlatformError, runBackend, networkProxy, requireWriteSession, activeAccount, credential, atomicJson, reportError, packageRoot } from './backend.mjs';

import { resolvePreupload, consumeResolution } from './kuaishou-resolution.mjs';

const runFile = promisify(execFile);

async function verifyVideoUpload(path, approval, copyTo) {
  const script = fileURLToPath(new URL('../../_shared/video_version.py', import.meta.url));
  try {
    const { stdout } = await runFile(process.platform === 'win32' ? 'python' : 'python3',
      [script, 'verify-upload', path, '--video-approval', approval, ...(copyTo ? ['--copy-to', copyTo] : [])],
      { timeout: 120000, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    return JSON.parse(stdout);
  } catch (error) {
    const message = error.stderr?.trim();
    const code = /^VIDEO_(?:VERSION_MISMATCH|UNCONFIRMED):/.exec(message || '')?.[0].slice(0, -1);
    throw new PlatformError(code || 'VIDEO_VERIFICATION_FAILED', code ? message : '上传前无法核对视频确认记录');
  }
}

export function take(args, flag, fallback) {
  const matches = args.flatMap((arg, index) => arg === flag || arg.startsWith(flag + '=') ? [index] : []);
  if (matches.length > 1) throw new PlatformError('USAGE', '不要重复指定 ' + flag);
  const index = matches[0] ?? -1;
  if (index < 0) return fallback;
  if (args[index].startsWith(flag + '=')) {
    const value = args[index].slice(flag.length + 1);
    if (!value) throw new PlatformError('USAGE', flag + ' 缺少参数');
    args.splice(index, 1);
    return value;
  }
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new PlatformError('USAGE', flag + ' 缺少参数');
  args.splice(index, 2);
  return value;
}
export function toggle(args, flag) {
  const index = args.indexOf(flag);
  if (index < 0) return false;
  args.splice(index, 1);
  return true;
}
function bounded(args, { list = false } = {}) {
  if (args.some(arg => /^(--all|--endpoint|--output|--cookie|--scope|--yes|-e|-o|-y)(=|$)/.test(arg))) throw new PlatformError('USAGE', '不支持无限翻页、覆盖端或输出格式；使用 --limit 与 --cursor');
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--limit=')) args.splice(i, 1, '--limit', args[i].slice(8));
  }
  if (args.filter(arg => arg === '--limit').length > 1) throw new PlatformError('USAGE', '不要重复指定 --limit');
  const limit = take(args, '--limit', list ? '20' : undefined);
  if (limit !== undefined) {
    if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) throw new PlatformError('USAGE', '--limit 范围为 1–100');
    args.push('--limit', limit);
  }
  return args;
}
export function methods(platform, role) { return platforms[platform][role] || []; }
export function allowed(platform, role, command) {
  if (!methods(platform, role).includes(command)) throw new PlatformError('UNSUPPORTED', '该工具不支持 ' + command + '；按能力表选择 hunter、平台专家或 expert-bd', 4);
}
async function status(platform, args, { maxAgeMs = 0, ticketTransfer } = {}) {
  const options = [...args];
  const alias = await activeAccount(platform, take(options, '--account') ?? take(options, '-a'));
  const file = join(stateHome, 'checks', platform, alias + '.json');
  const binding = async () => {
    const saved = await credential(platform, alias);
    return createHash('sha256').update(JSON.stringify({ scopes: saved.scopes,
      method: saved.method, user: saved.user, device: saved.device,
      proxy: await networkProxy(platform) })).digest('hex');
  };
  if (maxAgeMs > 0) {
    try {
      const cached = JSON.parse(await readFile(file, 'utf8'));
      if (cached.binding === await binding() && cached.at <= Date.now() && Date.now() - cached.at < Math.min(maxAgeMs, 60000)
          && cached.result?.data?.logged_in && cached.result.data.user?.id) {
        return { ...cached.result, authentication_cache_age_ms: Date.now() - cached.at };
      }
    } catch { /* A missing or changed proof requires the native check. */ }
  }
  await rm(file, { force: true });
  const result = await runBackend(platform, ['auth', 'status', ...args], { ticketTransfer });
  if (!result.data?.logged_in) {
    await rm(file, { force: true });
    throw new PlatformError('AUTH_REQUIRED', '当前登录态未通过在线校验', 2);
  }
  if (result.data.user?.id) try { await atomicJson(file, { at: Date.now(), binding: await binding(), result }); } catch {}
  return result;
}
function durationMs(value) {
  const match = /^(\d+)(s|m)$/.exec(value || '');
  const milliseconds = match ? Number(match[1]) * (match[2] === 'm' ? 60000 : 1000) : NaN;
  if (!(milliseconds >= 1000 && milliseconds <= 600000)) throw new PlatformError('USAGE', '--duration 使用 1s–10m 的整数时长');
  return milliseconds;
}
const WRITES = new Set(['like', 'unlike', 'collect', 'uncollect', 'repost', 'unrepost', 'follow', 'unfollow', 'add', 'create', 'update', 'delete', 'send']);
export async function call(platform, role, args) {
  const [resource, action, ...options] = args;
  const command = resource + ' ' + action;
  allowed(platform, role, command);
  const schema = await schemaFor(platform, command);
  bounded(options, { list: '--limit' in schema.options });
  if (options.some(arg => /^--gift(?:=|$)/.test(arg))) throw new PlatformError('UNSUPPORTED', '不提供礼物支付', 4);
  const confirm = toggle(options, '--confirm');
  if (['comment add', 'live send', 'msg send'].includes(command) && options.some(arg => arg === '--text' || arg.startsWith('--text='))) {
    const text = take(options, '--text');
    options.unshift(...(command === 'msg send' ? [text] : []));
    if (command !== 'msg send') options.push(text);
  }
  const parsed = await validateArgs(platform, command, options);
  if (platform === 'x' && command === 'feed list' && parsed.options.kind === 'following') throw new PlatformError('UNSUPPORTED', 'X 关注流尚不支持', 4);
  let writeAccount;
  if (WRITES.has(action)) {
    if (!confirm) return { ok: true, preview: true, platform, command, args: options, message: '已有动作授权时加 --confirm 执行' };
    const account = parsed.global.account;
    take(options, '--account');
    take(options, '-a');
    const alias = await activeAccount(platform, account);
    writeAccount = alias;
    options.push('--account', alias);
    await requireWriteSession(platform, alias);
    if (action === 'delete') options.push('--yes');
  }
  if (action === 'listen') {
    const duration = take(options, '--duration', '1m');
    const timeout = durationMs(duration) + 30000;
    options.push('--duration', duration, '-o', 'jsonl');
    return runBackend(platform, [resource, action, ...options], { stream: true, timeout });
  }
  return writeAccount ? locked(platform, writeAccount, () => runBackend(platform, [resource, action, ...options])) : runBackend(platform, [resource, action, ...options]);
}
export async function downloadMedia(platform, item, dir, { videoOnly = false, account } = {}) {
  const media = (item.media || []).filter(value => value.url && (!videoOnly || value.type === 'video'));
  if (!media.length) throw new PlatformError('MEDIA_UNAVAILABLE', '没有符合请求的媒体地址，不能把资料保存当作下载成功');
  await mkdir(dir, { recursive: true });
  let userAgent;
  try { userAgent = (await credential(platform, account)).device?.browser_identity?.userAgent; } catch { /* 无浏览器 UA 时使用 Node 默认请求头 */ }
  const paths = [];
  const proxy = await networkProxy(platform);
  const counters = {};
  for (const value of media) {
    const url = new URL(value.url);
    if (!['https:', 'http:'].includes(url.protocol)) throw new PlatformError('MEDIA_INVALID', '媒体地址必须是 HTTP(S)');
    const headers = { Referer: platforms[platform].origin + '/' };
    if (userAgent) headers['User-Agent'] = userAgent;
    // CDN 地址由平台返回。Cookie 不随媒体地址发送，也不随跨域重定向泄露。
    const response = proxy
      ? await (await import('wreq-js')).fetch(url.toString(), { headers, proxy, browser: userAgent?.includes('Firefox/') ? 'firefox_135' : 'chrome_131', timeout: 180000, redirect: 'follow', disableDefaultHeaders: true })
      : await fetch(url, { headers, signal: AbortSignal.timeout(180000) });
    if (!response.ok || !response.body || /text\/html|application\/json/.test(response.headers.get('content-type') || '')) throw new PlatformError('DOWNLOAD_FAILED', '媒体下载失败或返回登录页，停止本次采样');
    const type = value.type;
    counters[type] = (counters[type] || 0) + 1;
    const suffix = extname(url.pathname).slice(1).toLowerCase();
    const ext = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'mp4', 'webm', 'mov', 'm4a', 'mp3'].includes(suffix) ? suffix : ({ image: 'jpg', video: 'mp4', audio: 'm4a' }[type] || 'bin');
    const path = join(dir, type === 'video' && counters[type] === 1 ? 'video.' + ext : `${type}-${String(counters[type]).padStart(2, '0')}.${ext}`);
    const temp = path + '.' + process.pid + '.part';
    const body = typeof response.body.getReader === 'function' ? Readable.fromWeb(response.body) : Readable.from(response.body);
    try { await pipeline(body, createWriteStream(temp, { flags: 'wx' })); await import('node:fs/promises').then(fs => fs.rename(temp, path)); }
    finally { await rm(temp, { force: true }); }
    if (!(await stat(path)).size) throw new PlatformError('DOWNLOAD_FAILED', '媒体文件为空');
    paths.push(path);
  }
  return paths;
}
export async function fetchItem(platform, input) {
  const args = [...input];
  const dir = take(args, '--output-dir', undefined);
  const download = toggle(args, '--download-media');
  const videoOnly = toggle(args, '--video-only');
  const account = take(args, '--account', take(args, '-a', undefined));
  let target = args.some(arg => arg === '--url' || arg.startsWith('--url=')) ? take(args, '--url') : args.shift();
  if (!target || args.length) throw new PlatformError('USAGE', 'fetch <完整链接或作品ID> [--output-dir DIR --download-media --video-only]');
  if (platform === 'youtube' && /^[A-Za-z0-9_-]{11}$/.test(target)) target = 'https://youtu.be/' + target;
  if (download && !dir) throw new PlatformError('USAGE', '下载必须提供 --output-dir');
  const result = await runBackend(platform, ['item', 'get', target, ...(account ? ['--account', account] : [])]);
  const note = result.data;
  if (!note || typeof note.id !== 'string' || !note.id) throw new PlatformError('INVALID_ITEM', '详情没有返回完整作品 ID');
  if (videoOnly && (note.kind !== 'video' || platform !== 'youtube' && !note.media?.some(media => media.type === 'video'))) throw new PlatformError('VIDEO_REQUIRED', '图文或文本不能进入视频分析器', 4);
  const output = dir ? resolve(dir) : undefined;
  if (output) {
    await mkdir(output, { recursive: true });
    await writeFile(join(output, 'note.json'), JSON.stringify({ ...note, source_url: target, captured_at: new Date().toISOString() }, null, 2) + '\n');
  }
  if (download && platform === 'youtube') return { ok: true, platform, note, output_dir: output,
    ...await downloadYoutube(note.id, output, account, runBackend) };
  const mediaPaths = download ? await downloadMedia(platform, note, output, { videoOnly, account }) : [];
  return { ok: true, platform, note, media_paths: mediaPaths, output_dir: output || null };
}
async function tracked(args) {
  return new Promise((done, reject) => {
    const child = spawn(process.env.PUBLISHED_TRACK_CLI || 'published-track', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.on('error', () => reject(new PlatformError('RECORD_FAILED', '无法启动 published-track，请检查 wrapper 部署')));
    child.on('close', code => {
      let value;
      try { value = JSON.parse(stdout.trim()); } catch { /* 初始化信息可能在 JSON 前 */
        try { value = JSON.parse(stdout.trim().split('\n').at(-1)); } catch { /* 下方报错 */ }
      }
      if (code || !value || value.ok === false) reject(new PlatformError('RECORD_FAILED', '发布记录或指标写库失败，请单独重试入库，禁止重发内容'));
      else done(value);
    });
  });
}
async function locked(platform, account, callback) {
  const path = join(stateHome, 'locks', `${platform}-${account}.lock`);
  await mkdir(join(stateHome, 'locks'), { recursive: true, mode: 0o700 });
  try { await mkdir(path, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; throw new PlatformError('BUSY', '该账号正在执行写操作；等待完成后再处理'); }
  try { return await callback(); } finally { await rm(path, { recursive: true, force: true }); }
}
export async function resolvePublication(platform, receipt, backend = runBackend, wait = ms => new Promise(done => setTimeout(done, ms))) {
  const converters = platform === 'weibo' ? await import(pathToFileURL(join(packageRoot(), 'dist/platforms/weibo/web/sign.js'))) : {};
  const complete = completePublication(platform, receipt.result, receipt.user, converters);
  if (complete) return { ...receipt, state: 'published', result: complete };
  if (receipt.state !== 'accepted' || platform !== 'weibo' || !receipt.result?.publication?.media_id) return receipt;
  const policy = platforms.weibo.publication_resolution;
  for (let attempt = 0; attempt < policy.attempts; attempt++) {
    let response;
    try { response = await backend(platform, ['user', 'items', 'me', '--account', receipt.account, '--limit', String(policy.limit)], { timeout: 45000 }); }
    catch (error) { return { ...receipt, resolution_error: error instanceof PlatformError ? error.code : 'ERROR' }; }
    const match = Array.isArray(response.data) ? matchWeiboVideo(response.data, receipt.result.publication.media_id, receipt.user?.id, receipt.submitted_at) : null;
    if (match) {
      const result = completePublication(platform, match, receipt.user, converters);
      if (result) return { ...receipt, state: 'published', result: { ...result, publication: { ...receipt.result.publication, id_pending: false, id_kind: 'weibo_mid', resolution_source: 'own_items_media_id' } }, resolution_error: undefined };
    }
    if (attempt + 1 < policy.attempts) await wait(policy.interval_ms);
  }
  return receipt;
}

export async function publish(platform, input) {
  const args = [...input];
  const confirm = toggle(args, '--confirm');
  const videoApproval = take(args, '--video-approval', undefined);
  const sourceFolder = take(args, '--source-folder', undefined);
  const recordTitle = take(args, '--record-title', undefined);
  const distributeStatus = take(args, '--distribute-status', undefined);
  if (distributeStatus !== undefined && !['0', '1', '2'].includes(distributeStatus)) throw new PlatformError('USAGE', '--distribute-status 使用 0/1/2');
  const article = toggle(args, '--article');
  const account = take(args, '--account', take(args, '-a', undefined));
  const command = article ? 'article publish' : 'item publish';
  allowed(platform, 'publish', command);
  for (let i = 0; i < args.length; i++) {
    const inline = /^(--(?:image|video|cover|text))=(.*)$/s.exec(args[i]);
    if (inline) args.splice(i, 1, inline[1], inline[2]);
  }
  bounded(args);
  const parsed = await validateArgs(platform, command, args);
  if (parsed.global.raw) throw new PlatformError('USAGE', '发布需要标准化结果，不支持 --raw');
  if (platform === 'youtube') {
    if (!parsed.options.video || !parsed.options.title?.trim()) throw new PlatformError('USAGE', 'YouTube 发布必须提供 --video 与非空 --title');
    if (parsed.options.schedule && !(Date.parse(parsed.options.schedule) > Date.now())) throw new PlatformError('USAGE', '--schedule 必须是将来的 ISO 时间');
  }
  if (!sourceFolder) throw new PlatformError('USAGE', '发布必须提供 --source-folder，以便保存结果与记录发布');
  const images = args.filter(arg => arg === '--image').length;
  const hasVideo = args.includes('--video');
  if (videoApproval && args.filter(arg => arg === '--video').length !== 1) {
    throw new PlatformError('USAGE', '--video-approval 需要唯一的 --video');
  }
  if (images && hasVideo) throw new PlatformError('USAGE', '图片和视频不能同时发布');
  const maxImages = { x: 4, weibo: 15, kuaishou: 31 }[platform];
  if (maxImages && images > maxImages) throw new PlatformError('USAGE', `本平台最多 ${maxImages} 张图片`);
  if (platform === 'tiktok' && ((!images && !hasVideo) || (hasVideo && !args.includes('--cover')))) throw new PlatformError('USAGE', 'TikTok 需图片或视频，视频同时需要 --cover');
  if (platform === 'kuaishou' && !images && !hasVideo) throw new PlatformError('USAGE', '快手发布需图片或视频');
  if (args.includes('--ai-declaration')) throw new PlatformError('UNSUPPORTED', '此发布接口没有 AI 声明参数；需要平台声明时停止并交用户在原平台发布', 4);
  for (let i = 0; i < args.length; i++) {
    if (['--image', '--video', '--cover'].includes(args[i])) {
      const path = args[i + 1];
      if (!path || !((await stat(path)).isFile())) throw new PlatformError('USAGE', '请传存在的本地媒体文件绝对路径');
      if (platform === 'kuaishou' && args[i] === '--image' && (await stat(path)).size > 15 * 1024 * 1024) throw new PlatformError('USAGE', '快手单张图片不能超过15MB');
      if (platform === 'tiktok' && args[i] === '--video' && extname(path).toLowerCase() !== '.mp4') throw new PlatformError('USAGE', 'TikTok 发布视频只接受 MP4');
      args[i + 1] = resolve(path);
    }
  }
  const textArgs = [...args];
  const rawText = take(textArgs, '--text', '');
  const text = rawText.startsWith('@') ? await readFile(resolve(rawText.slice(1)), 'utf8') : rawText;
  const videoLimits = platforms[platform].video_publish;
  const captionPresent = text !== '' || parsed.options.title || parsed.options.tag?.length || parsed.options.topic?.length;
  if (hasVideo && videoLimits && (videoLimits.empty_caption && captionPresent || (parsed.options.visibility || 'public') !== videoLimits.visibility || videoLimits.immediate_only && parsed.options.schedule)) {
    throw new PlatformError('UNSUPPORTED', '快手视频接口目前仅覆盖空简介、仅自己可见、立即发布的分支；公开视频、标题/正文/话题或定时发布请在原平台完成', 4);
  }
  const weiboVideo = platform === 'weibo' && hasVideo ? videoTransportPolicy(platforms.weibo.video_transport) : undefined;
  if (weiboVideo && !weiboVideo.valid) throw new PlatformError('USAGE', weiboVideo.message);
  if (rawText.startsWith('@')) {
    const index = args.indexOf('--text');
    args[index + 1] = '@' + resolve(rawText.slice(1));
  }
  if (!text && !images && !hasVideo) throw new PlatformError('USAGE', '没有待发布内容');
  const recordDistribution = distributeStatus ?? (['kuaishou', 'youtube'].includes(platform) && hasVideo
    && (parsed.options.visibility === 'private' || platform === 'youtube' && parsed.options.schedule) ? '1' : undefined);
  const videoIndex = args.indexOf('--video') + 1;
  if (!confirm) return { ok: true, preview: true, platform, command, args, source_folder: resolve(sourceFolder), text,
    ...(videoApproval ? { video_confirmation: await verifyVideoUpload(args[videoIndex], videoApproval) } : {}),
    ...(recordDistribution !== undefined ? { distribute_status: Number(recordDistribution) } : {}),
    ...(platform === 'x' && !article ? await xTextPreview(text, parsed.options.thread) : {}), ...(weiboVideo ? { video_transport: { upload_timeout_seconds: weiboVideo.upload_timeout_seconds, process_timeout_seconds: weiboVideo.process_timeout_ms / 1000 } } : {}), message: '核对正文、媒体、可见范围和平台声明；已有发布授权时加 --confirm' };
  const alias = await activeAccount(platform, account);
  args.push('--account', alias);
  const folder = resolve(sourceFolder);
  await mkdir(folder, { recursive: true });
  const receiptPath = join(folder, `publish-result.${platform}.json`);
  let snapshotDirectory;
  return locked(platform, alias, async () => {
    let receipt;
    let resolvedRetryUserId;
    try { receipt = JSON.parse(await readFile(receiptPath, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (receipt && receipt.account !== alias) throw new PlatformError('ACCOUNT_MISMATCH', '作品目录已绑定其他发布账号，请核对结果文件');
    if (platform === 'youtube' && receipt?.result?.publication?.metadata_complete === false) {
      return { ok: false, platform, ...youtubePublicationFlags(receipt.result), recorded: false, result: receipt.result,
        receipt: receiptPath, message: '视频已创建，但元数据未完成；到 Studio 按该 ID 补设置，不要重新上传' };
    }
    if (receipt && !receipt.result && platform === 'kuaishou' && await consumeResolution(folder, alias, receipt)) {
      resolvedRetryUserId = receipt.user.id;
      receipt = undefined;
    }
    if (receipt && !receipt.result) {
      const failed = ['x', 'youtube'].includes(platform) && receipt.state === 'failed' && receipt.submission_attempted === false;
      throw new PlatformError(failed ? receipt.error : 'PUBLISH_UNKNOWN',
        receipt.state === 'awaiting_studio' ? '本目录等待 Studio 续接；完成后用 youtube-publish reconcile --source-folder DIR --publish-url URL --visibility public|private --confirm 回写收据，禁止重新上传'
          : failed ? '本目录上次操作在帖子提交前失败；保留收据，先处理账号或上传问题，不自动重试'
          : '已有未结案提交，先在本人作品或原平台核查，禁止自动重发', 1, receipt.diagnostic,
        platform === 'x' ? { stage: receipt.stage || 'unknown', submission_attempted: failed ? false : true,
          ...(receipt.failure_reason ? { failure_reason: receipt.failure_reason } : {}), receipt: receiptPath } : undefined);
    }
    if (!receipt) {
      let videoConfirmation;
      if (videoApproval) {
        snapshotDirectory = await mkdtemp(join(tmpdir(), 'xiaobei-video-'));
        const snapshot = join(snapshotDirectory, basename(args[videoIndex]));
        videoConfirmation = await verifyVideoUpload(args[videoIndex], videoApproval, snapshot);
        args[videoIndex] = snapshot;
      }
      await requireWriteSession(platform, alias);
      const ticketTransfer = platform === 'kuaishou' ? {} : undefined;
      let me;
      try {
        me = await status(platform, ['--account', alias], { maxAgeMs: 60000, ticketTransfer });
        if (resolvedRetryUserId && me.data?.user?.id !== resolvedRetryUserId)
          throw new PlatformError('ACCOUNT_MISMATCH', '重登录身份与原收据不同；阻止重试');
      }
      catch (error) {
        if (platform === 'x' && error instanceof PlatformError) {
          const failure = xPublicationFailure({ ...error.diagnostic, code: error.code, detail: { ...error.diagnostic?.detail,
            publication: { stage: 'preparing', submission_attempted: false } } });
          throw new PlatformError(failure.error, error.message, error.exitCode, error.diagnostic,
            { stage: 'authentication', submission_attempted: false, failure_reason: failure.failure_reason });
        }
        throw error;
      }
      const now = new Date();
      const publishDate = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
      receipt = { platform, account: alias, user: me.data.user, state: 'submitting', publish_date: publishDate, submitted_at: now.toISOString() };
      if (videoConfirmation) receipt.video_confirmation = videoConfirmation;
      await atomicJson(receiptPath, receipt);
      try {
        const result = await runBackend(platform, [...command.split(' '), ...args], { ticketTransfer });
        if (platform === 'youtube' && result.data?.id) {
          result.data.publication = { created: true, metadata_complete: true, public: null, playable: null,
            visibility: parsed.options.visibility || 'public', ...(parsed.options.schedule ? { scheduled_at: parsed.options.schedule } : {}) };
        }
        if (platform === 'tiktok' && result.data?.id && result.data.url?.includes('/@_/')) {
          if (me.data.user?.url?.includes('/@')) result.data.url = me.data.user.url.replace(/\/$/, '') + '/' + (result.data.kind === 'image' ? 'photo' : 'video') + '/' + result.data.id;
          else throw new PlatformError('PUBLISH_UNKNOWN', '提交返回作品ID，但账号用户名不可得，不能将占位链接当作成功链接');
        }
        if (result.data?.publication?.accepted) receipt = { ...receipt, state: 'accepted', result: result.data };
        else {
          const complete = await resolvePublication(platform, { ...receipt, result: result.data });
          if (complete.state !== 'published') throw new PlatformError('PUBLISH_UNKNOWN', '提交没有返回完整作品 ID，且没有平台接受提交的证据，请在原平台核查');
          receipt = complete;
        }
        if (platform === 'x') receipt = { ...receipt, stage: 'published', submission_attempted: true };
        await atomicJson(receiptPath, receipt);
      } catch (error) {
        const message = error instanceof PlatformError ? error.message : '本地处理失败，请检查依赖和输入';
        const diagnostic = error instanceof PlatformError ? error.diagnostic : undefined;
        if (platform === 'youtube') {
          const failure = youtubePublicationFailure(diagnostic);
          if (failure.state === 'awaiting_studio') {
            const formPath = join(folder, 'studio-upload.youtube.json');
            const form = { video: resolve(parsed.options.video), title: parsed.options.title, text,
              tags: parsed.options.tag || [], cover: parsed.options.cover ? resolve(parsed.options.cover) : null,
              visibility: parsed.options.visibility || 'public', schedule: parsed.options.schedule || null,
              message: '在 Studio 按本清单上传原文件并设置正式标题；核对简介、标签、封面、公开范围、定时及所需 AI 声明。完成后 reconcile 回写收据' };
            await atomicJson(formPath, form);
            receipt = { ...receipt, ...failure, error: 'STUDIO_ACTION_REQUIRED', error_message: message,
              diagnostic, studio_form: formPath };
            await atomicJson(receiptPath, receipt);
            let studio;
            try {
              const { prepareYoutubeStudio } = await import('./login.mjs');
              studio = await prepareYoutubeStudio(alias);
            } catch (error) { studio = { browser_status: 'unavailable', error: error.code || 'BROWSER_FAILED' }; }
            await atomicJson(receiptPath, { ...receipt, studio });
            return { ok: false, platform, error: 'STUDIO_ACTION_REQUIRED', ...failure, receipt: receiptPath,
              studio, studio_form: formPath, created: false, published: false,
              message: 'API 未取得发布凭据，尚未上传；已保留收据与表单清单。' +
                (studio.browser_status === 'ready' ? '原专属窗口已就绪，请在 Studio 继续。' : '专属窗口未就绪，请用 youtube-hunter login 打开原窗口后在 Studio 继续。') +
                '页面是否需要验证以实际显示为准；完成后用 youtube-publish reconcile 核对作品并刷新会话、回写结果，禁止重发' };
          }
          if (failure.video_id) {
            const result = { id: failure.video_id, url: failure.url, kind: 'video', title: parsed.options.title,
              author: me.data.user, status: parsed.options.schedule || parsed.options.visibility === 'private' ? 'private' : 'reviewing',
              publication: { created: true, metadata_complete: false, public: null, playable: null,
                ...(parsed.options.schedule ? { scheduled_at: parsed.options.schedule } : {}) } };
            receipt = { ...receipt, ...failure, result, error: error.code, error_message: message, ...(diagnostic ? { diagnostic } : {}) };
            await atomicJson(receiptPath, receipt);
            return { ok: false, platform, ...youtubePublicationFlags(result), recorded: false, result, receipt: receiptPath,
              message: '视频已创建，后续设置未完成；按返回 ID 到 Studio 核查，禁止重新上传。' + message };
          }
          await atomicJson(receiptPath, { ...receipt, ...failure, error: error.code || 'ERROR', error_message: message, ...(diagnostic ? { diagnostic } : {}) });
          throw new PlatformError(failure.submission_attempted ? 'PUBLISH_UNKNOWN' : error.code || 'PUBLISH_FAILED',
            (failure.submission_attempted ? '提交结果未知，先核查本人作品，禁止直接重发。' : '尚未提交建视频请求。') + message,
            error.exitCode || 1, diagnostic, { ...failure, receipt: receiptPath });
        }
        if (platform === 'x') {
          const failure = xPublicationFailure(diagnostic);
          const messagePrefix = failure.submission_attempted
            ? '已尝试帖子提交，结果未知；保留收据，核查本人作品，禁止重发。'
            : failure.error === 'ACCOUNT_SUSPENDED' ? '账号已暂停，操作停止于帖子提交前，尚未提交帖子。'
            : '操作在帖子提交前失败，尚未提交帖子。';
          await atomicJson(receiptPath, { ...receipt, ...failure, error_message: message, ...(diagnostic ? { diagnostic } : {}) });
          throw new PlatformError(failure.error, messagePrefix + message, error.exitCode || 1, diagnostic,
            { stage: failure.stage, submission_attempted: failure.submission_attempted,
              failure_reason: failure.failure_reason, receipt: receiptPath });
        }
        await atomicJson(receiptPath, { ...receipt, state: 'unknown', error: error.code || 'ERROR', error_message: message, ...(diagnostic ? { diagnostic } : {}) });
        throw new PlatformError('PUBLISH_UNKNOWN', `发布结果未知，结果文件已保存；核查本人作品或原平台，禁止重发。${message}`, 1, diagnostic);
      }
    }
    const confirmation = receipt.video_confirmation ? { video_confirmation: receipt.video_confirmation } : {};
    if (receipt.state === 'accepted' || platform === 'kuaishou' && receipt.state === 'published') {
      receipt = await resolvePublication(platform, receipt);
      await atomicJson(receiptPath, receipt);
      if (receipt.state === 'accepted') return { ok: true, platform, accepted: true, published: false, recorded: false, resolution_pending: true, result: receipt.result, receipt: receiptPath, ...confirmation, message: platform === 'weibo' ? '平台已明确接受提交，作品 ID 尚待确认；保留收据，稍后重跑同一目录只查询本人作品，不会再次发布。不要删除收据或改目录重发' : '平台已明确接受提交，尚未取得创作者作品 ID；请用 kuaishou-engagement list 或原平台核查。保留 accepted 收据，重跑不会再次发布，不拿上传 fileId 拼造作品链接' };
    }
    if (!receipt.recorded) {
      try {
        const reference = receipt.result.publication;
        const record = await tracked(['record', '--platform', platforms[platform].workspace, '--title', recordTitle || receipt.result.title || receipt.result.text || text || receipt.result.id, '--content-type', article ? 'article' : receipt.result.kind === 'video' ? 'video' : 'post', '--source-folder', folder, ...(receipt.result.url ? ['--publish-url', receipt.result.url] : []), ...(platform === 'kuaishou' && reference?.id_kind ? ['--notes', JSON.stringify({ platform_runtime: { id: receipt.result.id, id_kind: reference.id_kind, status: receipt.result.status, ownership_status: reference.ownership_status } })] : []), ...(recordDistribution !== undefined ? ['--distribute-status', recordDistribution] : []), '--account', alias, '--publish-date', receipt.publish_date]);
        receipt = { ...receipt, recorded: true, record };
        await atomicJson(receiptPath, receipt);
      } catch (error) {
        return { ok: true, platform, published: true, ...(platform === 'youtube' ? youtubePublicationFlags(receipt.result) : {}), recorded: false, result: receipt.result, receipt: receiptPath, ...confirmation, message: error.message };
      }
    }
    return { ok: true, platform, published: true, ...(platform === 'youtube' ? youtubePublicationFlags(receipt.result) : {}), recorded: true, result: receipt.result, receipt: receiptPath, ...confirmation };
  }).finally(async () => {
    if (snapshotDirectory) await rm(snapshotDirectory, { recursive: true, force: true }).catch(() => {});
  });
}
function metricsOf(platform, item) {
  const metrics = {};
  for (const [key, column] of Object.entries(platforms[platform].metrics)) {
    const value = item.stats?.[key];
    if (Number.isSafeInteger(value) && value >= 0) metrics[column] = value;
  }
  return metrics;
}
export function itemId(platform, value) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (platform === 'x' && /(^|\.)(x|twitter)\.com$/.test(host)) return /\/status\/(\d+)/.exec(url.pathname)?.[1];
    if (platform === 'tiktok' && /(^|\.)tiktok\.com$/.test(host)) return /\/(?:video|photo)\/(\d+)/.exec(url.pathname)?.[1];
    if (platform === 'kuaishou' && /(^|\.)kuaishou\.com$/.test(host)) return /\/(?:short-video|fw\/photo)\/([^/]+)/.exec(url.pathname)?.[1] || url.searchParams.get('photoId');
    if (platform === 'youtube') {
      const id = host === 'youtu.be' ? url.pathname.slice(1).split('/')[0]
        : /(^|\.)youtube\.com$/.test(host) ? url.searchParams.get('v') || /\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1] : null;
      return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null;
    }
  } catch { /* 不能从完整来源识别，不猜内容ID */ }
  return null;
}
export async function engagement(platform, action, input) {
  const args = [...input];
  const account = take(args, '--account', take(args, '-a', undefined));
  const alias = await activeAccount(platform, account);
  const recordId = take(args, '--record-id', undefined);
  if (recordId && !/^[1-9]\d*$/.test(recordId)) throw new PlatformError('USAGE', '--record-id 必须为数据库行 ID');
  if (action === 'fetch' && !recordId) throw new PlatformError('USAGE', 'fetch 必须传 --record-id；它是发布表行 ID');
  const accountArgs = ['--account', alias];
  const ticketTransfer = platform === 'kuaishou' ? {} : undefined;
  const me = await status(platform, accountArgs, { ticketTransfer });
  const listArgs = bounded(args, { list: true });
  if (listArgs.includes('--raw')) throw new PlatformError('USAGE', 'engagement 需要标准化指标，不支持 --raw');
  await validateArgs(platform, platform === 'x' ? 'user items' : 'item list', platform === 'x' ? ['me', ...listArgs] : listArgs);
  const result = await runBackend(platform, platform === 'x' ? ['user', 'items', 'me', ...accountArgs, ...listArgs] : ['item', 'list', ...accountArgs, ...listArgs], { ticketTransfer });
  if (!Array.isArray(result.data)) throw new PlatformError('INVALID_RESPONSE', '本人作品列表没有返回数组');
  if (action === 'list') return result;
  const rows = await tracked(['query', '--platform', platforms[platform].workspace, ...(recordId ? ['--id', recordId] : ['--limit', '100'])]);
  if (!Array.isArray(rows)) throw new PlatformError('RECORD_FAILED', '发布记录查询没有返回数组');
  const selected = rows.filter(row => (!recordId || String(row.id) === recordId) && row.account === alias);
  if (recordId && !selected.length) throw new PlatformError('ACCOUNT_MISMATCH', '记录不存在、超出查询范围或不属于当前账号');
  const updates = [], skipped = [];
  const ownIds = new Set([me.data.user?.id]);
  if (platform === 'kuaishou') {
    const saved = await credential(platform, alias);
    for (const scope of Object.values(saved.scopes || {})) {
      for (const cookie of scope.cookies || []) if (cookie.name === 'userId' && cookie.value) ownIds.add(cookie.value);
    }
  }
  for (const row of selected) {
    const id = itemId(platform, row.publish_url) || (platform === 'kuaishou' ? creatorRecordId(row) : null);
    const item = result.data.find(item => id && item.id === id);
    if (!item) { skipped.push({ id: row.id, reason: 'NOT_IN_FETCHED_PAGE' }); continue; }
    if (item.author?.id && !ownIds.has(item.author.id)) throw new PlatformError(platform === 'kuaishou' ? 'ACCOUNT_UNVERIFIED' : 'ACCOUNT_MISMATCH',
      platform === 'kuaishou' ? '主站与创作者作者 ID 尚无已验证映射，停止指标回填并核实归属' : '作品作者不属于当前账号，停止指标回填');
    if (['x', 'youtube'].includes(platform) && !item.author?.id) throw new PlatformError('ACCOUNT_UNVERIFIED', '作品缺少作者，停止回填');
    const metrics = metricsOf(platform, item);
    if (!Object.keys(metrics).length) { skipped.push({ id: row.id, reason: 'METRICS_UNAVAILABLE' }); continue; }
    await tracked(['update-metrics', '--platform', platforms[platform].workspace, '--id', String(row.id), ...Object.entries(metrics).flatMap(([key, value]) => ['--' + key, String(value)])]);
    updates.push({ id: row.id, content_id: item.id, metrics });
  }
  return { ok: true, platform, account: alias, source: platform === 'x' ? 'user.items:me' : 'creator:item.list', captured_at: new Date().toISOString(), updates, skipped, page: result.page };
}
export async function main(argv = process.argv.slice(2)) {
  let [platform, role, ...input] = argv;
  const globals = [];
  while (/^(--account|-a)(=|$)/.test(input[0] || '')) {
    const flag = input.shift();
    globals.push(flag);
    if (!flag.includes('=')) {
      const value = input.shift();
      if (!value || value.startsWith('-')) throw new PlatformError('USAGE', flag + ' 缺少参数');
      globals.push(value);
    }
  }
  const action = input.shift();
  let args = [...globals, ...input];
  platform = canonical(platform);
  if (!action || ['--help', '-h', 'help'].includes(action) || args.includes('--help') || args.includes('-h')) {
    emit({ ok: true, platform, role, commands: role === 'hunter' ? ['check', 'methods', 'search', 'user', 'user-posts', 'comments', 'fetch', 'call', 'login', 'login-confirm', ...(methods(platform, role).some(key => key.startsWith('live ')) ? ['live'] : []), ...(platform === 'kuaishou' ? [] : ['login-status', 'export', ...(platform === 'tiktok' ? ['prepare-write'] : [])])] : role === 'engagement' ? ['check', 'list', 'fetch --record-id <行ID>', 'daily'] : role === 'publish' ? ['check', 'methods', platform === 'youtube' ? 'publish --source-folder DIR --video FILE --title TITLE [--text DESCRIPTION --tag TAG --cover FILE --visibility public|private --schedule ISO --confirm]' : 'publish --source-folder DIR --text TEXT [--image FILE | --video FILE] [--confirm]', ...(platform === 'youtube' ? ['delete VIDEO [--confirm]', 'reconcile --source-folder DIR --publish-url URL --visibility public|private [--publish-date YYYY-MM-DD] [--confirm]'] : []), ...(platform === 'kuaishou' ? ['resolve-preupload --source-folder DIR --account ALIAS [--evidence FILE --receipt-sha256 SHA256 --confirm]'] : [])] : methods(platform, role),
      global_options: { '--account ALIAS': '可放在子命令前或后；公开读取可用 guest', '--help': '显示帮助；发布工具同时返回平台字段说明' },
      ...(role === 'publish' ? { schemas: await Promise.all(methods(platform, role).map(key => schemaFor(platform, key))), wrapper_options: { '--source-folder DIR': '发布与 reconcile 的作品目录', '--video-approval FILE': '视频确认记录', '--record-title TITLE': '入库标题', '--distribute-status 0|1|2': '分发状态', '--confirm': '执行已有授权的动作' } } : {}),
      ...(platform === 'youtube' && role === 'hunter' ? { login_options: { '--keep-browser': 'export/login-confirm 后保留原专属窗口；网页操作后需再次 export' } } : {}),
      call_syntax: '<resource> <action> [平台选项]；写操作默认预览，加 --confirm 执行' });
    return;
  }
  if (action === 'check') {
    if (role === 'publish' && platform === 'tiktok') {
      const options = [...args];
      await requireWriteSession(platform, take(options, '--account', take(options, '-a', undefined)));
    }
    const result = await status(platform, args);
    return emit(platform === 'youtube' && role === 'publish'
      ? { ...result, authentication_only: true, upload_permission: 'unknown',
        message: '登录校验通过；发布操作凭据在提交前由 Studio 单独校验，check 不保证上传权限' } : result);
  }
  if (role === 'hunter' && ['login', 'login-status', 'login-confirm', 'export', 'prepare-write'].includes(action)) {
    if (platform === 'kuaishou') {
      if (!['login', 'login-confirm'].includes(action)) throw new PlatformError('UNSUPPORTED', '快手使用 login/login-confirm 的 QR 或短信流程', 4);
      bounded(args);
      const { kuaishouLogin } = await import('./kuaishou-login.mjs');
      return emit(await kuaishouLogin(action, args));
    }
    const { main: login } = await import('./login.mjs');
    return login([action === 'login-confirm' ? 'export' : action, '--platform', platform, ...args]);
  }
  if (action === 'methods' && ['hunter', 'interact', 'im', 'live', 'publish', 'creator'].includes(role)) return emit({ ok: true, platform, methods: methods(platform, role), schemas: await Promise.all(methods(platform, role).map(key => schemaFor(platform, key))) });
  if (role === 'hunter' && action === 'fetch') return emit(await fetchItem(platform, args));
  if (platform === 'youtube' && role === 'publish' && action === 'reconcile') {
    const sourceFolder = take(args, '--source-folder');
    const url = take(args, '--publish-url');
    const visibility = take(args, '--visibility');
    const date = take(args, '--publish-date');
    const account = await activeAccount(platform, take(args, '--account', take(args, '-a')));
    const confirm = toggle(args, '--confirm');
    if (!sourceFolder || args.length) throw new PlatformError('USAGE', 'reconcile 需要 --source-folder、--publish-url、--visibility，未知参数不支持');
    const { refreshYoutubeSession } = await import('./login.mjs');
    return emit(await locked(platform, account, () => reconcileYoutube({ folder: resolve(sourceFolder), account, url, visibility, date, confirm },
      { refresh: refreshYoutubeSession,
        fetchItem: async (url, account) => (await runBackend(platform, ['item', 'get', url, '--account', account])).data,
        track: tracked })));
  }
  if (platform === 'kuaishou' && role === 'publish' && action === 'resolve-preupload') {
    const folderArg = take(args, '--source-folder');
    if (!folderArg) throw new PlatformError('USAGE', '需要 --source-folder');
    const folder = resolve(folderArg);
    const account = await activeAccount(platform, take(args, '--account'));
    const evidencePath = take(args, '--evidence');
    const expected = take(args, '--receipt-sha256');
    const confirm = toggle(args, '--confirm');
    if (args.length) throw new PlatformError('USAGE', '未知结案参数');
    const evidence = evidencePath ? JSON.parse(await readFile(resolve(evidencePath), 'utf8')) : undefined;
    return emit(await locked(platform, account, () => resolvePreupload(folder, account, evidence, confirm, expected)));
  }
  if (role === 'publish' && ['publish', 'post'].includes(action)) {
    const result = await publish(platform, args);
    emit(result);
    if (result.ok === false) process.exitCode = 1;
    return;
  }
  if (role === 'publish' && platform === 'youtube' && action === 'delete') return emit(await call(platform, role, ['item', 'delete', ...args]));
  if (role === 'engagement' && ['list', 'fetch', 'daily'].includes(action)) return emit(await engagement(platform, action, args));
  if (role === 'publish' || role === 'engagement') throw new PlatformError('USAGE', '不支持该子命令');
  if (role === 'creator' && action !== 'call') throw new PlatformError('USAGE', '使用 call channel create [--name NAME --handle HANDLE] [--confirm]');
  const aliases = { search: ['item', 'search'], user: ['user', 'get'], 'user-search': ['user', 'search'], 'user-posts': ['user', 'items'], comments: ['comment', 'list'] };
  const interactAliases = { retweet: 'repost', unretweet: 'unrepost', bookmark: 'collect', unbookmark: 'uncollect' };
  if (role === 'hunter' && aliases[action]) args = [...aliases[action], ...args];
  else if (role === 'hunter' && action === 'live') {
    if (!args.length || ['--help', '-h', 'help'].includes(args[0])) return emit({ ok: true, platform, methods: methods(platform, role).filter(key => key.startsWith('live ')) });
    if (args[0] !== 'call') args = ['live', args[0] === 'room' ? 'get' : args[0], ...args.slice(1)];
    else args = args.slice(1);
    if (args[0] !== 'live') throw new PlatformError('UNSUPPORTED', 'live 子命令仅允许公开直播读取', 4);
  }
  else if (action === 'call') { /* args 已含 resource action */ }
  else if (role === 'interact' && ['follow', 'unfollow'].includes(action)) args = ['user', action, ...args];
  else if (role === 'interact' && ['comment', 'reply'].includes(action)) args = ['comment', 'add', ...args];
  else if (role === 'interact') args = ['item', interactAliases[action] || action, ...args];
  else if (role === 'im') args = ['msg', action, ...args];
  else if (role === 'live') args = ['live', action === 'room' ? 'get' : action, ...args];
  else throw new PlatformError('USAGE', '请使用 help 中列出的子命令或 call');
  const result = await call(platform, role, args);
  if (args[1] !== 'listen') emit(result);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(reportError);
