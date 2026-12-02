// Local recovery only: never calls the platform or submits media.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { PlatformError, atomicJson } from './backend.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');
const name = 'publish-resolution.kuaishou.json';
function fail(message) { throw new PlatformError('RECOVERY_BLOCKED', message); }
export function eligible(receipt) {
  const d = receipt?.diagnostic?.detail;
  return receipt?.platform === 'kuaishou' && receipt.state === 'unknown' && !receipt.result &&
    receipt.error === 'UPSTREAM' && d?.result === 300043 &&
    d.request?.stage === 'upload_pre' && d.request.method === 'POST' &&
    d.request.host === 'cp.kuaishou.com' &&
    d.request.path === '/rest/cp/works/v2/video/pc/upload/pre' && d.request.status === 200;
}
export async function resolvePreupload(folder, account, evidence, confirm, expected) {
  const raw = await readFile(join(folder, 'publish-result.kuaishou.json'));
  const receipt = JSON.parse(raw);
  if (!eligible(receipt) || receipt.account !== account) fail('仅支持同账号 upload_pre 300043；其他未知结果保持阻断');
  const digest = hash(raw);
  if (!confirm) return { ok: true, preview: true, receipt_sha256: digest, account, source_folder: folder,
    requires: ['同账号 App 未出现作品的人工核查', '明确重试授权', '已重新登录', '--receipt-sha256 与预览一致'], published: false };
  if (expected !== digest) fail('原收据发生变化或未提供预览 SHA256');
  if (evidence?.account !== account || evidence?.user_id !== receipt.user?.id ||
      evidence?.app_absence_confirmed !== true || evidence?.retry_authorized !== true ||
      evidence?.relogin_completed !== true || !evidence?.authorization_ref || !evidence?.checked_at || !evidence?.operator)
    fail('缺少绑定账号、人工核查、重新登录或授权证据');
  const path = join(folder, name);
  try { const previous = JSON.parse(await readFile(path));
    if (previous.receipt_sha256 === digest && !previous.consumed_at) return { ok: true, already_resolved: true, resolution: path, published: false };
    fail('已有其他或已消耗的结案，不覆盖审计记录');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const archive = join(folder, 'publish-audit.kuaishou', digest + '.json');
  await mkdir(join(folder, 'publish-audit.kuaishou'), { recursive: true, mode: 0o700 });
  try { await writeFile(archive, raw, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (hash(await readFile(archive)) !== digest) fail('归档校验失败');
  await writeFile(path, JSON.stringify({ version: 1, platform: 'kuaishou', account,
    user_id: receipt.user.id, receipt_sha256: digest, archive, disposition: 'confirmed_absent_preupload_failure',
    evidence, authorized_at: new Date().toISOString(), consumed_at: null }, null, 2) + String.fromCharCode(10), { flag: 'wx', mode: 0o600 });
  return { ok: true, resolution: path, archive, receipt_sha256: digest, retry_ready: true, published: false };
}
// Called only under the publisher's existing account lock. Original unknown receipts remain blocked unless
// this exact receipt has an explicit, unused, account-bound authorization and a verified original archive.
export async function consumeResolution(folder, account, receipt) {
  let resolution;
  const path = join(folder, name);
  try { resolution = JSON.parse(await readFile(path)); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (!eligible(receipt) || resolution.version !== 1 || resolution.platform !== 'kuaishou' ||
      resolution.disposition !== 'confirmed_absent_preupload_failure' || resolution.account !== account ||
      resolution.user_id !== receipt.user?.id || resolution.consumed_at) fail('结案不适用于当前收据或已消耗');
  const raw = await readFile(join(folder, 'publish-result.kuaishou.json'));
  if (hash(raw) !== resolution.receipt_sha256 || hash(await readFile(resolution.archive)) !== resolution.receipt_sha256)
    fail('原收据或审计归档已变化');
  const e = resolution.evidence;
  if (!e?.app_absence_confirmed || !e?.retry_authorized || !e?.relogin_completed ||
      e.account !== account || e.user_id !== receipt.user.id || !e.authorization_ref) fail('授权证据无效');
  await atomicJson(path, { ...resolution, consumed_at: new Date().toISOString() });
  return true;
}
