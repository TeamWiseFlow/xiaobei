import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eligible, resolvePreupload, consumeResolution } from '../../crews/main/skills/platform-runtime/scripts/kuaishou-resolution.mjs';
const receipt = { platform: 'kuaishou', state: 'unknown', account: 'default', user: { id: 'test-user' }, error: 'UPSTREAM', diagnostic: { detail: { result: 300043, request: { stage: 'upload_pre', method: 'POST', host: 'cp.kuaishou.com', path: '/rest/cp/works/v2/video/pc/upload/pre', status: 200 } } } };
const evidence = { account: 'default', user_id: 'test-user', app_absence_confirmed: true, retry_authorized: true, relogin_completed: true, authorization_ref: 'unit-test-only', checked_at: '2026-11-30', operator: 'test' };
async function fixture(fn) { const dir = await mkdtemp(join(tmpdir(), 'ks-resolution-test-')); try { await writeFile(join(dir, 'publish-result.kuaishou.json'), JSON.stringify(receipt)); await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); } }
test('strict preupload eligibility rejects other states/stages/results', () => {
  assert(eligible(receipt));
  for (const changed of [{ ...receipt, state: 'submitting' }, { ...receipt, result: { id: 'posted' } }, { ...receipt, platform: 'x' }, { ...receipt, diagnostic: { detail: { result: 300043, request: { stage: 'submit' } } } }]) assert.equal(eligible(changed), false);
});
test('unknown without resolution remains blocked', () => fixture(async dir => assert.equal(await consumeResolution(dir, 'default', receipt), false)));
test('preview writes no resolution', () => fixture(async dir => { const p = await resolvePreupload(dir, 'default'); assert(p.preview); await assert.rejects(readFile(join(dir, 'publish-resolution.kuaishou.json'))); }));
test('explicit authorization and matching hash required', () => fixture(async dir => { const p = await resolvePreupload(dir, 'default'); await assert.rejects(resolvePreupload(dir, 'default', evidence, true, 'bad')); await assert.rejects(resolvePreupload(dir, 'default', { ...evidence, retry_authorized: false }, true, p.receipt_sha256)); await assert.rejects(resolvePreupload(dir, 'other')); }));
test('archive exact original; one use only; original untouched by resolution', () => fixture(async dir => { const original = await readFile(join(dir, 'publish-result.kuaishou.json')); const p = await resolvePreupload(dir, 'default'); const r = await resolvePreupload(dir, 'default', evidence, true, p.receipt_sha256); assert.deepEqual(await readFile(r.archive), original); assert.deepEqual(await readFile(join(dir, 'publish-result.kuaishou.json')), original); assert.equal(await consumeResolution(dir, 'default', receipt), true); await assert.rejects(consumeResolution(dir, 'default', receipt)); }));
test('receipt tampering blocks use', () => fixture(async dir => { const p = await resolvePreupload(dir, 'default'); await resolvePreupload(dir, 'default', evidence, true, p.receipt_sha256); await writeFile(join(dir, 'publish-result.kuaishou.json'), JSON.stringify({ ...receipt, publish_date: 'changed' })); await assert.rejects(consumeResolution(dir, 'default', receipt)); }));
test('archive tampering and account mismatch block use', () => fixture(async dir => { const p = await resolvePreupload(dir, 'default'); const r = await resolvePreupload(dir, 'default', evidence, true, p.receipt_sha256); await assert.rejects(consumeResolution(dir, 'other', receipt)); await writeFile(r.archive, 'changed'); await assert.rejects(consumeResolution(dir, 'default', receipt)); }));
