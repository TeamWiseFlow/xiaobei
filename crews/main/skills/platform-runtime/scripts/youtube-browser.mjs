import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { BrowserClient, resolveLaunchOptions } from '../../../../../browser/dist/client/index.js';
import { validateProfile } from '../../../../../browser/dist/state/identity-schema.js';
import { stateHome } from './backend.mjs';

const SESSION = 'youtube';
const HTTP_ONLY = new Set(['SID', 'HSID', 'SSID', 'LOGIN_INFO', 'YSC', '__Secure-1PSID', '__Secure-3PSID', '__Secure-1PSIDTS', '__Secure-3PSIDTS', '__Secure-YNID', '__Secure-ROLLOUT_TOKEN', '__Secure-1PSIDCC', '__Secure-3PSIDCC']);
const error = (code, message) => Object.assign(new Error(message), { code });

// Reuse the exported YouTube profile and native browser ownership/leases.
// Never install a browser, transfer a session to a new fingerprint, or take
// control of an existing user window. Tests inject only the client boundary.
export async function openYoutubeBrowser(options, { runBotGuard, client = new BrowserClient({ session: SESSION }), launchOptions = resolveLaunchOptions } = {}) {
  const identity = options.identity;
  if (!identity?.persistent || !identity.userAgent || !identity.identity?.fingerprintHash)
    throw error('BROWSER_IDENTITY_REQUIRED', '缺少 YouTube 同次浏览器身份，请通过 youtube-hunter login/export 重新导出');
  const launch = launchOptions(SESSION, { headless: true, proxy: options.proxy, idleTimeout: 180000 });
  if (!launch.persistent || resolve(launch.persistent) !== resolve(identity.persistent))
    throw error('BROWSER_IDENTITY_MISMATCH', 'YouTube API 会话与专属浏览器 profile 不一致，停止发布并核对登录导出');
  const profile = validateProfile(launch.persistent);
  if (!profile || createHash('sha256').update(JSON.stringify(profile.fingerprint)).digest('hex').slice(0, 16) !== identity.identity.fingerprintHash)
    throw error('BROWSER_IDENTITY_MISMATCH', '原 YouTube 浏览器身份缺失或已变化；请重新登录导出，不创建新身份承接旧会话');
  const locks = join(process.env.PLATFORM_RUNTIME_STATE_HOME || stateHome, 'locks');
  const lock = join(locks, 'browser-youtube.lock');
  await mkdir(locks, { recursive: true, mode: 0o700 });
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (e) { if (e.code !== 'EEXIST') throw e; throw error('BROWSER_BUSY', 'YouTube 正在登录、导出或发布，请等待原任务结束'); }

  let started = false, leaseToken, temporary, closing, renewal, renewalBusy = false, renewalError;
  const request = async (action, params = {}, deadlineMs = 60000) => {
    if (renewalError) throw renewalError;
    const response = await client.request(action, params, { leaseToken, deadlineMs });
    if (!response.ok) throw error(response.error?.code || 'BROWSER_FAILED', response.error?.message || 'Xiaobei Browser 操作失败');
    return response.data || {};
  };
  const evaluate = async (expression, deadlineMs) => (await request('eval', { expression }, deadlineMs)).result;
  const terminate = () => { void close().finally(() => process.exit(143)); };
  const interrupt = () => { void close().finally(() => process.exit(130)); };
  const close = () => closing ??= (async () => {
    clearInterval(renewal);
    process.removeListener('SIGTERM', terminate); process.removeListener('SIGINT', interrupt);
    try {
      if (started) {
        const response = await client.stop({ leaseToken });
        if (!response.ok) throw error(response.error?.code || 'BROWSER_FAILED', 'Xiaobei Browser 未确认关闭');
      }
    } finally {
      if (temporary) await rm(temporary, { recursive: true, force: true });
      await rm(lock, { recursive: true, force: true });
    }
  })();
  try {
    const status = await client.status();
    if (status.running) throw error('BROWSER_BUSY', 'YouTube 专属浏览器正在使用；先结束该窗口的任务，不自动关闭或切换现有窗口');
    await client.start(launch);
    started = true;
    process.once('SIGTERM', terminate); process.once('SIGINT', interrupt);
    const leased = await request('lease.acquire', { ttlMs: 120000 });
    leaseToken = leased.leaseToken;
    if (!leaseToken) throw error('BROWSER_FAILED', 'Xiaobei Browser 未发放任务 lease');
    renewal = setInterval(async () => {
      if (renewalBusy || closing) return;
      renewalBusy = true;
      try { await request('lease.renew', { ttlMs: 120000 }); }
      catch (e) { if (e.code !== 'SESSION_BUSY') renewalError = e; }
      finally { renewalBusy = false; }
    }, 30000);
    renewal.unref();

    const actual = await request('identity', { op: 'show' });
    if (actual.userAgent !== identity.userAgent || resolve(actual.persistent || '') !== resolve(identity.persistent)
        || actual.identity?.fingerprintHash !== identity.identity.fingerprintHash)
      throw error('BROWSER_IDENTITY_MISMATCH', 'Xiaobei Browser 身份与 API 导出不一致，请在原专属窗口重新登录导出，不自动重建身份');
    const before = (await request('cookies', { op: 'list' })).cookies || [];
    const comparable = ['SID', '__Secure-3PSID'].flatMap(name => {
      const old = before.find(c => c.name === name && /(^|\.)youtube\.com$/.test(String(c.domain).replace(/^\./, '')))?.value;
      const saved = options.cookies.find(c => c.name === name)?.value;
      return old && saved ? [old === saved] : [];
    });
    if (comparable.includes(false)) throw error('BROWSER_SESSION_MISMATCH', '专属浏览器与所选 API 会话不匹配，未覆盖浏览器 Cookie；请重新登录导出所选账号');
    temporary = await mkdtemp(join(tmpdir(), 'xiaobei-youtube-'));
    const path = join(temporary, 'cookies.json');
    const cookies = options.cookies.map(c => {
      const cookie = { name: c.name, value: c.value, path: c.path || '/', secure: true, sameSite: 'None', httpOnly: HTTP_ONLY.has(c.name), expires: c.expires > 0 ? c.expires : -1 };
      if (c.name.startsWith('__Host-')) { delete cookie.path; cookie.url = 'https://www.youtube.com/'; }
      else cookie.domain = c.domain;
      return cookie;
    });
    await writeFile(path, JSON.stringify(cookies), { mode: 0o600 });
    await request('cookies', { op: 'import', path });
    const page = await request('open', { url: options.url });
    const url = page.url || (await request('url')).url;
    if (!url || !/^https:\/\/(studio\.youtube\.com|accounts\.google\.[a-z.]+)\//.test(url))
      throw error('BROWSER_FAILED', 'YouTube Studio 未到达预期页面，停止发布');
    return {
      url,
      async attest(req) {
        const name = req.bg.globalName || req.fallbackGlobal;
        const loaded = `!!(globalThis[${JSON.stringify(name)}] && typeof globalThis[${JSON.stringify(name)}].a === 'function')`;
        if (!(await evaluate(loaded))) {
          await evaluate(req.interpreter, 120000);
          if (!(await evaluate(loaded))) throw error('UPSTREAM', 'Google 网页校验脚本未初始化，停止本轮发布');
        }
        const result = await evaluate(`(${runBotGuard.toString()})(${JSON.stringify(req.bg)}, ${JSON.stringify(req.binding)}, 30000, ${JSON.stringify(req.fallbackGlobal)})`, 60000);
        if (typeof result !== 'string' || !result) throw error('UPSTREAM', 'Google 网页校验未返回结果，停止本轮发布');
        return result;
      },
      async cookies() {
        const fresh = (await request('cookies', { op: 'list' })).cookies || [];
        return fresh.map(c => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expires > 0 ? c.expires : null }));
      },
      close,
    };
  } catch (e) {
    await close().catch(() => {});
    throw e;
  }
}
