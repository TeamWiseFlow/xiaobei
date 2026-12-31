import { mkdir, rename, rm, lstat, readFile, open } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { PlatformError } from './backend.mjs';

async function acquire(path) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await open(path, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify({ pid: process.pid })); }
      catch (error) { await file.close(); await rm(path, { force: true }); throw error; }
      return async () => { await file.close(); await rm(path, { force: true }); };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let reaper;
      try { reaper = await open(path + '.reap', 'wx', 0o600); }
      catch (claim) { if (claim.code === 'EEXIST') throw new PlatformError('DOWNLOAD_BUSY', '同一作品的下载锁正在恢复'); throw claim; }
      try {
        // Serialize stale-lock recovery and re-read the current owner. A second
        // recovering process must never unlink a newly acquired live lock.
        const info = await lstat(path).catch(missing => { if (missing.code !== 'ENOENT') throw missing; return null; });
        if (!info) continue;
        if (!info.isFile() || info.isSymbolicLink() || info.size > 128) throw new PlatformError('DOWNLOAD_BUSY', '下载锁无效');
        let owner;
        try { owner = JSON.parse(await readFile(path, 'utf8')).pid; } catch { /* active writer */ }
        if (!Number.isSafeInteger(owner) || owner < 1) throw new PlatformError('DOWNLOAD_BUSY', '同一作品正在下载');
        try { process.kill(owner, 0); } catch (probe) {
          if (probe.code === 'ESRCH') { await rm(path); continue; }
        }
        throw new PlatformError('DOWNLOAD_BUSY', '同一作品正在下载');
      } finally { await reaper.close(); await rm(path + '.reap', { force: true }); }
    }
  }
  throw new PlatformError('DOWNLOAD_BUSY', '同一作品正在下载');
}

// A stable private staging directory retains verified tracks/segments on failure.
// Only the complete pair becomes visible through one directory rename.
export async function downloadYoutube(target, directory, account, backend) {
  const output = resolve(directory);
  await mkdir(output, { recursive: true });
  const key = createHash('sha256').update(JSON.stringify([2, target, account || 'default'])).digest('hex').slice(0, 24);
  const stage = join(output, '.youtube-download-' + key);
  const release = await acquire(stage + '.lock');
  try {
    await mkdir(stage, { recursive: true, mode: 0o700 });
    const stageInfo = await lstat(stage);
    if (!stageInfo.isDirectory() || stageInfo.isSymbolicLink()) throw new PlatformError('DOWNLOAD_FAILED', '下载暂存目录无效');
    const result = await backend('youtube', ['item', 'download', target, '--dir', stage,
      ...(account ? ['--account', account] : [])], { timeout: 900000 });
    if (!Array.isArray(result.data) || !result.data.length) throw new PlatformError('DOWNLOAD_FAILED', 'YouTube 没有返回下载文件');
    const files = [];
    for (const file of result.data) {
      if (typeof file.path !== 'string' || dirname(resolve(file.path)) !== stage
          || !['video', 'audio'].includes(file.type)) throw new PlatformError('DOWNLOAD_FAILED', 'YouTube 下载结果无效');
      const info = await lstat(file.path);
      if (!info.isFile() || info.isSymbolicLink() || !info.size || info.size !== file.size) throw new PlatformError('DOWNLOAD_FAILED', 'YouTube 媒体文件为空或大小不符');
      files.push({ path: join(output, basename(file.path)), type: file.type, source: file.path });
    }
    if (!files.some(file => file.type === 'video') || !files.some(file => file.type === 'audio')) {
      throw new PlatformError('DOWNLOAD_FAILED', 'YouTube 缺少独立视频轨或音频轨，不能交给分析器');
    }
    if (new Set(files.map(file => file.source)).size !== files.length) throw new PlatformError('DOWNLOAD_FAILED', 'YouTube 下载结果重复');
    const delivered = join(output, 'youtube-' + randomUUID());
    await rename(stage, delivered);
    const path = file => join(delivered, basename(file.source));
    return { media_paths: files.map(path), audio_paths: files.filter(file => file.type === 'audio').map(path),
      video_paths: files.filter(file => file.type === 'video').map(path) };
  } finally { await release(); }
}
