import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  generateTotpCode,
  MemoryTotpReplayStore,
} from '../packages/auth/dist/index.js';
import { createAuthenticatedTotpVerifier } from '../examples/totp-mfa/verify-totp.mjs';

const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('TOTP MFA example consumes a valid code once for an authenticated principal', async () => {
  const replayStore = new MemoryTotpReplayStore();
  const code = await generateTotpCode(SECRET);
  const rateLimitedUsers = [];
  const lookedUpUsers = [];
  const verify = createAuthenticatedTotpVerifier({
    replayStore,
    async enforceRateLimit(userId) { rateLimitedUsers.push(userId); },
    async loadActiveCredential(userId) {
      lookedUpUsers.push(userId);
      return { id: 'mfa-credential-opaque-1', secret: SECRET };
    },
  });

  assert.equal(await verify({ principal: { id: 'user-1' }, code }), true);
  assert.equal(await verify({ principal: { id: 'user-1' }, code }), false);
  assert.deepEqual(rateLimitedUsers, ['user-1', 'user-1']);
  assert.deepEqual(lookedUpUsers, ['user-1', 'user-1']);
});

test('TOTP MFA example trusts the server principal, not a caller-supplied user ID', async () => {
  const lookedUpUsers = [];
  const verify = createAuthenticatedTotpVerifier({
    replayStore: new MemoryTotpReplayStore(),
    async enforceRateLimit(userId) { assert.equal(userId, 'authenticated-user'); },
    async loadActiveCredential(userId) {
      lookedUpUsers.push(userId);
      return { id: 'mfa-credential-opaque-2', secret: SECRET };
    },
  });
  const code = await generateTotpCode(SECRET);

  assert.equal(await verify({
    principal: { id: 'authenticated-user' },
    userId: 'attacker-selected-user',
    code,
  }), true);
  assert.deepEqual(lookedUpUsers, ['authenticated-user']);
});

test('TOTP MFA example rate-limits before credential lookup and fails closed when blocked', async () => {
  let credentialLookupCalled = false;
  const verify = createAuthenticatedTotpVerifier({
    replayStore: new MemoryTotpReplayStore(),
    async enforceRateLimit() { throw new Error('rate limit exceeded'); },
    async loadActiveCredential() { credentialLookupCalled = true; return { id: 'mfa-1', secret: SECRET }; },
  });

  await assert.rejects(verify({ principal: { id: 'user-1' }, code: '000000' }), /rate limit exceeded/);
  assert.equal(credentialLookupCalled, false);
  assert.equal(await verify({ principal: undefined, code: '000000' }), false);
});

test('TOTP MFA example uses the replay-protected verifier, not the stateless helper', async () => {
  const source = await readFile(new URL('../examples/totp-mfa/verify-totp.mjs', import.meta.url), 'utf8');
  assert.match(source, /verifyTotpCodeOnce/);
  assert.doesNotMatch(source, /\bverifyTotpCode\s*\(/);
});
