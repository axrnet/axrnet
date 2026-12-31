import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createArgon2idPasswordHasher,
  DatabaseTotpReplayStore,
  generateTotpCode,
  MemorySessionStore,
  MemoryTotpReplayStore,
  Pbkdf2PasswordHasher,
  serializeCookie,
  SessionManager,
  verifyTotpCodeOnce,
} from '../packages/auth/dist/index.js';

const TOTP_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const TOTP_AT = 1_700_000_000_000;

test('TOTP one-time verifier rejects replay of an already accepted time step', async () => {
  const store = new MemoryTotpReplayStore();
  const code = await generateTotpCode(TOTP_SECRET, TOTP_AT, { window: 0 });
  assert.equal(await verifyTotpCodeOnce(TOTP_SECRET, 'user-1', code, store, { at: TOTP_AT, window: 0 }), true);
  assert.equal(await verifyTotpCodeOnce(TOTP_SECRET, 'user-1', code, store, { at: TOTP_AT, window: 0 }), false);
});

test('TOTP one-time verifier is atomic under concurrent replay attempts', async () => {
  const store = new MemoryTotpReplayStore();
  const code = await generateTotpCode(TOTP_SECRET, TOTP_AT, { window: 0 });
  const results = await Promise.all(Array.from({ length: 32 }, () =>
    verifyTotpCodeOnce(TOTP_SECRET, 'user-concurrent', code, store, { at: TOTP_AT, window: 0 }),
  ));
  assert.equal(results.filter(Boolean).length, 1);
});

test('TOTP replay store rejects older time steps after a newer accepted step', async () => {
  const store = new MemoryTotpReplayStore();
  assert.equal(await store.accept('user-steps', 100), true);
  assert.equal(await store.accept('user-steps', 99), false);
  assert.equal(await store.accept('user-steps', 100), false);
  assert.equal(await store.accept('user-steps', 101), true);
});

test('Session cookie serializer rejects attribute injection and enforces __Host- requirements', () => {
  assert.throws(() => serializeCookie('axrnet_session', 'token', { path: '/; Domain=attacker.test', secure: true }), /Cookie path/);
  assert.throws(() => serializeCookie('axrnet_session', 'token', { path: '/\r\nSet-Cookie: evil=x', secure: true }), /Cookie path/);
  assert.throws(() => serializeCookie('axrnet_session', 'token', { sameSite: 'Invalid', secure: true }), /SameSite/);
  assert.throws(() => serializeCookie('axrnet_session', 'token', { maxAge: Number.MAX_SAFE_INTEGER + 1, secure: true }), /maxAge/);
  assert.throws(() => serializeCookie('__Host-axrnet_session', 'token', { secure: false }), /__Host-/);
  assert.throws(() => serializeCookie('__Host-axrnet_session', 'token', { secure: true, path: '/app' }), /__Host-/);
  assert.match(serializeCookie('__Host-axrnet_session', 'token', { secure: true, path: '/', httpOnly: true }), /^__Host-axrnet_session=.*; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
});

test('SessionManager rejects duplicate same-name cookies as ambiguous', async () => {
  const manager = new SessionManager(new MemorySessionStore(), { secure: true, cookieName: '__Host-axrnet_session' });
  assert.equal(manager.readCookie('__Host-axrnet_session=first; __Host-axrnet_session=second'), undefined);
  assert.equal(manager.readCookie('__Host-axrnet_session=single'), 'single');
});

test('MemorySessionStore isolates stored and returned session objects', async () => {
  const store = new MemorySessionStore();
  const roles = ['member'];
  const attributes = { flags: { admin: false } };
  const record = {
    idHash: 'hash-123',
    principal: { id: 'user-1', roles, attributes },
    data: { preferences: { theme: 'light' } },
    createdAt: 1,
    expiresAt: 2,
  };
  await store.set(record);
  roles.push('root');
  attributes.flags.admin = true;
  const firstRead = await store.get('hash-123');
  assert.deepEqual(firstRead.principal.roles, ['member']);
  assert.equal(firstRead.principal.attributes.flags.admin, false);
  firstRead.principal.roles.push('owner');
  firstRead.principal.attributes.flags.admin = true;
  firstRead.data.preferences.theme = 'dark';
  const secondRead = await store.get('hash-123');
  assert.deepEqual(secondRead.principal.roles, ['member']);
  assert.equal(secondRead.principal.attributes.flags.admin, false);
  assert.equal(secondRead.data.preferences.theme, 'light');
});

test('PBKDF2 verifier rejects overlong passwords before deriving a key', async () => {
  const hasher = new Pbkdf2PasswordHasher({ iterations: 100_000 });
  const encoded = await hasher.hash('a sufficiently long password');
  assert.equal(await hasher.verify('a sufficiently long password', encoded), true);
  assert.equal(await hasher.verify('x'.repeat(1025), encoded), false);
});

test('Argon2id verifier rejects overlong passwords without calling the runtime', async () => {
  let verifyCalls = 0;
  const runtime = {
    argon2id: 2,
    async hash() { return '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA'; },
    async verify() { verifyCalls += 1; return true; },
  };
  const hasher = createArgon2idPasswordHasher(runtime);
  assert.equal(await hasher.verify('x'.repeat(1025), '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA'), false);
  assert.equal(verifyCalls, 0);
  assert.equal(await hasher.verify('valid input', '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA'), true);
  assert.equal(verifyCalls, 1);
});

// Keep the imported Database adapter exercised through the real provider integration
// suite; this test guards its public export so accidental omission fails locally.
test('DatabaseTotpReplayStore is exported for durable multi-instance replay protection', () => {
  assert.equal(typeof DatabaseTotpReplayStore, 'function');
});
