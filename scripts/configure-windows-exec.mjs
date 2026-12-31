#!/usr/bin/env node
// Scheduled tasks inherit the task host PATH. Persist owned tool paths for agent exec.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function configureWindowsExec(root, file) {
  const original = fs.readFileSync(file, 'utf8');
  const config = JSON.parse(original);
  // Crew setup creates state/bin later during a fresh install.
  const directories = [path.join(root, 'tools/python/Scripts'), path.join(root, 'bin'),
    path.join(path.dirname(file), 'bin'), path.join(root, 'tools/node'),
    ...['tools/ffmpeg/bin', 'tools/git/cmd', 'tools/git/bin'].map(value => path.join(root, value))
      .filter(directory => fs.existsSync(directory))];
  function prepend(exec) {
    if (exec.pathPrepend !== undefined && (!Array.isArray(exec.pathPrepend) ||
        exec.pathPrepend.some(value => typeof value !== 'string')))
      throw new Error('Invalid tools.exec.pathPrepend; existing config preserved');
    exec.pathPrepend = [...new Set([...directories, ...(exec.pathPrepend ?? [])])];
  }
  config.tools ??= {};
  config.tools.exec ??= {};
  prepend(config.tools.exec);
  for (const agent of Object.values(config.agents?.entries ?? {})) {
    if (agent?.tools?.exec?.pathPrepend !== undefined) prepend(agent.tools.exec);
  }
  const updated = JSON.stringify(config, null, 2) + '\n';
  if (updated !== original) {
    if (fs.readFileSync(file, 'utf8') !== original) throw new Error('Configuration changed while preparing Windows paths; retry');
    fs.writeFileSync(file, updated);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: configure-windows-exec.mjs ROOT CONFIG');
    configureWindowsExec(path.resolve(process.argv[2]), path.resolve(process.argv[3]));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
