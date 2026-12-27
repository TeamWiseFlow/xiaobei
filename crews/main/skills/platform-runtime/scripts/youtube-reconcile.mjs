import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, isAbsolute, normalize, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { PlatformError, atomicJson } from './backend.mjs';
import { youtubePublicationFlags } from './youtube-publication.mjs';

export function youtubeVideoId(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
    const id = url.hostname === 'youtu.be' ? url.pathname.slice(1).split('/')[0]
      : /^(?:www\.|m\.)?youtube\.com$/.test(url.hostname)
        ? url.searchParams.get('v') || /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1] : undefined;
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : undefined;
  } catch { return; }
}

// Confirmation refers to a video already completed in Studio. This operation
// refreshes and reads the account, then repairs local records; it never uploads.
export async function reconcileYoutube({ folder, account, url, visibility, date, confirm }, { refresh, fetchItem, track }) {
  const id = youtubeVideoId(url);
  if (!id || !['public', 'private'].includes(visibility))
    throw new PlatformError('USAGE', '提供真实 YouTube 作品链接 --publish-url 和已在 Studio 核对的 --visibility public|private');
  const path = join(folder, 'publish-result.youtube.json');
  const raw = await readFile(path);
  let receipt = JSON.parse(raw);
  if (receipt.platform !== 'youtube' || receipt.account !== account || !receipt.user?.id)
    throw new PlatformError('ACCOUNT_MISMATCH', '收据的平台、账号或频道不匹配，未修改原结果');
  if (receipt.result?.id && receipt.result.id !== id)
    throw new PlatformError('RECEIPT_CONFLICT', '收据已绑定另一个视频 ID，禁止覆盖');
  const publishDate = date || receipt.publish_date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(publishDate || '') || !Number.isFinite(Date.parse(publishDate))
      || new Date(publishDate).toISOString().slice(0, 10) !== publishDate)
    throw new PlatformError('USAGE', '--publish-date 使用有效 YYYY-MM-DD 日期');
  if (!confirm) return { ok: true, preview: true, platform: 'youtube', account, video_id: id, receipt: path,
    source_folder: folder, visibility, publish_date: publishDate,
    message: '确认该作品已在 Studio 完成后加 --confirm；将刷新当前专属窗口会话、读取作品核对频道并修复本地收据与记录，不上传视频' };

  const session = await refresh(account);
  if (session.user_id !== receipt.user.id)
    throw new PlatformError('ACCOUNT_MISMATCH', '当前账号频道与原收据不一致，未读取作品或修改原结果');
  const item = await fetchItem(url, account);
  if (item?.id !== id || item.author?.id !== receipt.user.id)
    throw new PlatformError('ACCOUNT_UNVERIFIED', '作品 ID 或所属频道与原收据不一致，未修改原结果');
  if (!item.title?.trim()) throw new PlatformError('MATERIAL_UNAVAILABLE', '未读到真实作品标题，未修改原结果');
  if (visibility === 'public' && item.status === 'private')
    throw new PlatformError('RECEIPT_CONFLICT', '作品返回私享状态，与声明的公开范围冲突，请核对 Studio');
  const digest = createHash('sha256').update(raw).digest('hex');
  const audit = join(folder, 'publish-audit.youtube', digest + '.json');
  await mkdir(join(folder, 'publish-audit.youtube'), { recursive: true, mode: 0o700 });
  try { await writeFile(audit, raw, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (createHash('sha256').update(await readFile(audit)).digest('hex') !== digest)
    throw new PlatformError('RECOVERY_BLOCKED', '原收据归档校验失败');
  const result = { ...item, kind: 'video', url: 'https://www.youtube.com/watch?v=' + id,
    status: visibility === 'private' ? 'private' : item.status,
    publication: { created: true, metadata_complete: true, source: 'manual_studio_publish',
      visibility, visibility_source: 'operator_confirmation', ownership_verified: true, playable: null } };
  const prior = receipt.resolution;
  receipt = { platform: 'youtube', account, user: receipt.user, state: 'published', stage: 'manual_studio_publish',
    submission_attempted: true, publish_date: publishDate, result,
    ...(receipt.video_confirmation ? { video_confirmation: receipt.video_confirmation } : {}),
    resolution: { source: 'manual_studio_publish', previous_receipt: prior?.previous_receipt || audit,
      confirmed_at: new Date().toISOString(), session_refreshed: session.refreshed || prior?.session_refreshed || false } };
  // Save the known ID before recording. A database failure must still block reupload.
  await atomicJson(path, receipt);
  try {
    const records = await track(['query', '--platform', 'youtube']);
    if (!Array.isArray(records)) throw new PlatformError('RECORD_FAILED', '发布记录查询没有返回数组');
    const matches = records.filter(row => youtubeVideoId(row.publish_url) === id);
    if (matches.length > 1) throw new PlatformError('RECORD_CONFLICT', '同一作品有多条发布记录，请先核对原记录');
    const existing = matches[0];
    if (existing) {
      const source = normalize(existing.source_folder || '');
      const sameFolder = isAbsolute(source) ? resolve(source) === folder
        : source !== '.' && !source.split(sep).includes('..') && folder.endsWith(sep + source);
      if (!sameFolder || existing.publish_date !== publishDate || existing.account && existing.account !== account)
        throw new PlatformError('RECORD_CONFLICT', '原发布记录的目录、日期或账号不同，请核对原记录；未创建重复行');
    }
    const note = JSON.stringify({ source: 'manual_studio_publish', video_id: id });
    const notes = existing?.notes ? existing.notes.includes(note) ? existing.notes : existing.notes + '\n' + note : note;
    const record = await track(['record', '--platform', 'youtube', '--source-folder', existing?.source_folder || folder,
      '--title', item.title, '--content-type', 'video', '--publish-url', result.url, '--publish-date', publishDate,
      '--account', account, '--distribute-status', visibility === 'private' ? '1' : String(existing?.distribute_status ?? 0),
      '--notes', notes]);
    receipt = { ...receipt, recorded: true, record };
    await atomicJson(path, receipt);
  } catch (error) {
    return { ok: true, platform: 'youtube', ...youtubePublicationFlags(result), recorded: false, result,
      receipt: path, session, message: '作品已核对并写回防重收据；记录入库失败，可重跑 reconcile 补入库：' + error.message };
  }
  return { ok: true, platform: 'youtube', ...youtubePublicationFlags(result), recorded: true, result, receipt: path, session };
}
