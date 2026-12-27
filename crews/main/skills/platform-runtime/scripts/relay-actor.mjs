// One API runner serves one command. A guest or new login has no saved actor.
import { createHmac } from 'node:crypto';
import * as module from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function attachRelayActor(root, platform, args, user) {
  delete process.env.XIAOBEI_RELAY_ACTOR;
  if (typeof module.registerHooks !== 'function' || !process.env.OFB_KEY || (args[0] === 'auth' && args[1] !== 'status') ||
      args.includes('--guest') || args.includes('--anonymous') ||
      !['string', 'number'].includes(typeof user?.id) ||
      (typeof user.id === 'number' && !Number.isSafeInteger(user.id)) ||
      !/^[A-Za-z0-9_.:@-]{1,128}$/.test(String(user.id))) return;
  const tag = createHmac('sha256', process.env.OFB_KEY)
    .update(`ofb-account-v1\0${platform}\0${user.id}`).digest('hex');
  process.env.XIAOBEI_RELAY_ACTOR = platform + ':' + tag;

  // Keep the pinned backend archive intact. Its remote-sign module uses
  // a sibling HTTP worker. Select our maintained adapter for this import only.
  const embedded = pathToFileURL(join(root, 'dist/core/remote-sign.js')).href;
  const adapter = new URL('./relay-sign.mjs', import.meta.url).href;
  return module.registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (resolved.url === embedded) return { ...resolved, url: adapter };
      return resolved;
    },
  });
}
