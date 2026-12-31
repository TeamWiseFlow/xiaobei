// Internal Python/PowerShell adapter: keep payloads off Windows command lines and reuse
// the public CLI's parser, launch rules, leases and v1 response envelope.
import { main } from '../dist/cli.js';
import { Readable } from 'node:stream';

try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('CLI input exceeds 1 MiB');
    chunks.push(chunk);
  }
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  const args = Array.isArray(parsed) ? parsed : parsed?.argv;
  if (!Array.isArray(args) || args.some(value => typeof value !== 'string'))
    throw new Error('Expected an array of CLI arguments');
  const stdin = !Array.isArray(parsed) && typeof parsed.stdin === 'string'
    ? Readable.from([Buffer.from(parsed.stdin, 'utf8')]) : process.stdin;
  await main(args, process.argv[2] === '--compat', stdin);
} catch {
  console.log(JSON.stringify({ protocolVersion: 1, ok: false,
    error: { code: 'INVALID_ARGUMENT', message: 'Invalid UTF-8 CLI argument input' } }));
  process.exitCode = 2;
}
