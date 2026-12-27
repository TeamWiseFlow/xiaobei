// A single CLI workflow can run auth status and then a second backend process.
// Pass only that workflow's short-lived WWW ticket through private child IPC.
// Never save it in credentials, the status cache, argv, env or stdout.
import { createHash } from 'node:crypto';

function binding(ctx, cookies, scope) {
  const id = ctx.credential?.user?.id;
  if (!id || !scope.key || !scope.account) return;
  return createHash('sha256').update(JSON.stringify([scope, id, ctx.config?.proxy,
    ctx.credential.device, ctx.credential.method, cookies])).digest('hex');
}

function usable(ticket, now) {
  return ticket && Number.isFinite(ticket.at) && now >= ticket.at && now - ticket.at < 60000 &&
    typeof ticket.code === 'string' && /^[a-f0-9]{64}$/.test(ticket.code) &&
    typeof ticket.token === 'string' && /^[!-~]{88}$/.test(ticket.token) && !ticket.token.includes(';');
}

export function installTicketTransfer({ Ks, credentialCookies }, { identity, capture }, incoming, clock = Date.now) {
  const original = Ks.prototype.init;
  const save = Ks.prototype.save;
  let started, outgoing;
  Ks.prototype.init = async function (cookies) {
    const ticket = incoming;
    incoming = undefined;
    started = clock();
    if (cookies === undefined && usable(ticket, started)) {
      const pairs = credentialCookies(this.ctx.credential);
      const expected = binding(this.ctx, pairs, identity);
      if (expected && ticket.binding === expected) {
        cookies = [...pairs, ['kwscode', ticket.code], ['kwssectoken', ticket.token]];
        // The SDK reconstructs signers on cookie updates. Never extend the
        // lifetime of the inherited pair when it builds one from cookies.
        const make = this.s.newSigner;
        this.s.newSigner = function (...args) {
          const signer = make.apply(this, args);
          if (signer.kwscode === ticket.code && signer.secToken === ticket.token) signer.issuedAt = ticket.at;
          return signer;
        };
      }
    }
    return original.call(this, cookies);
  };
  Ks.prototype.save = function (...args) {
    const result = save.apply(this, args);
    const s = this.s;
    if (capture && s.cookie('kwpsecproductname') === 'kuaishou-vision' && s.cookie('did') &&
        s.cookie('kwfv1') && /^\d{17}$/.test(s.cookie('wid'))) {
      const ticket = { at: started, code: s.cookie('kwscode'), token: s.cookie('kwssectoken'),
        binding: binding(this.ctx, credentialCookies(this.ctx.credential), identity) };
      if (ticket.binding && usable(ticket, clock())) outgoing = ticket;
    }
    return result;
  };
  return () => outgoing;
}
