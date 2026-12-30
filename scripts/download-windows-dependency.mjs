#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadAsset, verify } from '../browser/scripts/download-asset.mjs';

export async function downloadWindowsDependency(name, cache) {
  const pins = JSON.parse(fs.readFileSync(new URL('./windows-dependencies.lock.json', import.meta.url), 'utf8'));
  const pin = Object.hasOwn(pins, name) && pins[name];
  if (!pin || !/^[a-f0-9]{64}$/.test(pin.sha256) || path.basename(pin.file) !== pin.file)
    throw new Error('Unknown or invalid Windows dependency pin');
  fs.mkdirSync(cache, { recursive: true });
  const target = path.join(cache, pin.file);
  if (fs.existsSync(target)) { await verify(target, pin.sha256); return target; }
  await downloadAsset(pin.url, `${target}.part`, pin.sha256);
  fs.renameSync(`${target}.part`, target);
  return target;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: download-windows-dependency.mjs git|ffmpeg CACHE_DIR');
    console.log(await downloadWindowsDependency(process.argv[2], path.resolve(process.argv[3])));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
