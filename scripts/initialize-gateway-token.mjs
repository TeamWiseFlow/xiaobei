#!/usr/bin/env node
// Bootstrap an inline token before any native config validation or service install.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export function initializeGatewayToken(file) {
  const original = fs.readFileSync(file);
  const config = JSON.parse(original);
  const auth = config.gateway?.auth;
  // Preserve other auth modes, existing secrets and external secret references.
  if (auth?.mode && auth.mode !== 'token') return { generated: false };
  if (!auth?.mode && auth?.password != null) return { generated: false };
  if (auth?.token != null && (typeof auth.token !== 'string' || auth.token.trim()))
    return { generated: false };
  if (Object.hasOwn(config, '$include'))
    throw new Error('Included configs require the upstream ownership-aware config workflow');
  config.gateway ??= {};
  config.gateway.auth ??= {};
  config.gateway.auth.mode = 'token';
  config.gateway.auth.token = randomBytes(32).toString('hex');
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    if (!fs.readFileSync(file).equals(original))
      throw new Error('Configuration changed during token initialization; retry against the current file');
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return { generated: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: initialize-gateway-token.mjs CONFIG');
    console.log(JSON.stringify(initializeGatewayToken(path.resolve(process.argv[2]))));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
