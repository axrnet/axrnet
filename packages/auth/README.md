# @axrnet/auth

Session and authorization primitives for AXRNET. The package keeps its persistence and password-hashing dependencies injectable.

## Persistent sessions

```ts
import { DatabaseSessionStore, SessionManager } from '@axrnet/auth';

const sessions = new SessionManager(new DatabaseSessionStore(db), {
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'Lax',
  ttlMs: 7 * 24 * 60 * 60 * 1000,
});

const created = await sessions.create({ id: 'user-123', roles: ['editor'] });
// Return created.cookie in Set-Cookie. Keep created.token in an HttpOnly cookie.
// Only the token hash is persisted in SQL.
```

`DatabaseSessionStore` supports AXRNET PostgreSQL and MySQL adapters. It creates `axrnet_sessions` lazily. Schedule `deleteExpired()` for cleanup. Use `SessionManager.rotate()` after authentication or privilege changes.

## Password hashing

`Pbkdf2PasswordHasher` uses PBKDF2-HMAC-SHA-256 with a default 600,000 iteration work factor. This package does not bundle Argon2id. The `PasswordHasher` interface is the extension point for an application-provided Argon2id/scrypt implementation. Password reset, email verification, MFA and brute-force defenses are not provided as a complete account system.

```ts
import { Pbkdf2PasswordHasher } from '@axrnet/auth';
const passwords = new Pbkdf2PasswordHasher();
const encoded = await passwords.hash('use-a-long-random-secret');
const valid = await passwords.verify('use-a-long-random-secret', encoded);
```

## Redis sessions

```ts
import { RedisSessionStore, SessionManager } from '@axrnet/auth';

const sessions = new SessionManager(new RedisSessionStore(redis, { prefix: 'my-app:sessions:' }));
```

The client is expected to expose node-redis-compatible `get`, `set(key, value, { PX })` and `del` methods. Redis TTL handles expired session cleanup. Use TLS, a dedicated ACL user and a private network for production.

## Password reset and email verification tokens

`AccountTokenManager` issues purpose-bound random tokens and stores only their SHA-256 hashes. `MemoryAccountTokenStore` is for tests only; use `DatabaseAccountTokenStore` or an application-specific durable store in production. A new token invalidates the previous token for the same subject and purpose. Concurrent issuances are serialized with a database advisory lock (PostgreSQL transaction-scoped lock or MySQL/MariaDB `GET_LOCK`). Consumption is one-time; database consumption is performed in a transaction with a row lock. The lock wait defaults to 30 seconds and can be configured with `lockTimeoutSeconds`. Custom `DatabaseAdapter` implementations must implement `withAdvisoryLock` to use `DatabaseAccountTokenStore`; otherwise provide an application-specific `AccountTokenStore`.

```ts
import { AccountTokenManager, DatabaseAccountTokenStore } from '@axrnet/auth';

const tokens = new AccountTokenManager(new DatabaseAccountTokenStore(db), { ttlMs: 30 * 60_000 });
const reset = await tokens.issue(user.id, 'password-reset');
// Send reset.token to the user over HTTPS. Never log it.
const subjectId = await tokens.consume(submittedToken, 'password-reset');
if (!subjectId) throw new Error('Invalid or expired token');
```

The application must still rate-limit issuance/consumption, avoid account-enumeration responses, notify users after credential changes and update the password inside its own transaction.

## Argon2id

For production password hashing, use an audited Argon2id implementation. AXRNET exposes `createArgon2idPasswordHasher(runtime)` as an adapter for a compatible library such as the `argon2` npm package; the native package is intentionally not bundled into the portable framework core.

```ts
import argon2 from 'argon2';
import { createArgon2idPasswordHasher } from '@axrnet/auth';

const passwords = createArgon2idPasswordHasher(argon2);
```

The default Argon2id parameters are 19 MiB memory, 2 iterations and 1 lane. Benchmark and tune them on the deployment hardware, and rehash after successful login when parameters change.

## MFA

The package includes RFC 6238 TOTP generation and verification helpers plus one-time recovery-code generation/consumption. Store TOTP secrets encrypted at rest, require a password/re-authentication for enrollment and disabling, use rate limiting, and persist recovery-code hash removal atomically. The helpers do not implement a full account UI or an enrollment flow by themselves.

## TOTP replay protection

`verifyTotpCode()` is a stateless RFC 6238 code verifier. It does not identify a user and cannot by itself prevent the same valid time-step code from being submitted again. Do not use that helper as the complete verification gate for an authentication flow.

Use `verifyTotpCodeOnce()` with a stable account identifier and an atomic replay store. For production and multi-instance deployments, use `DatabaseTotpReplayStore` with the AXRNET PostgreSQL or MySQL/MariaDB adapter; it serializes acceptance per TOTP credential key with a database advisory lock and stores the last accepted time step. Pass a stable, non-secret credential identifier (for example, an opaque MFA credential ID); use a distinct key for each separately enrolled authenticator. `MemoryTotpReplayStore` is only for tests and single-process local development.

```ts
import { DatabaseTotpReplayStore, verifyTotpCodeOnce } from '@axrnet/auth';

const replay = new DatabaseTotpReplayStore(db); // creates axrnet_totp_replay lazily
const accepted = await verifyTotpCodeOnce(
  credential.totpSecret,
  credential.id, // stable, non-secret ID unique to this authenticator
  submittedCode,
  replay,
  { window: 1 },
);
if (!accepted) throw new Error('Invalid or already-used verification code');
```

The function signature is `verifyTotpCodeOnce(secret, subjectId, code, store, options)`. Keep the TOTP secret encrypted at rest and rate-limit verification attempts. `subjectId` must be a stable, non-secret authenticator/credential ID, not a user-supplied value; use a distinct ID for each separately enrolled authenticator and generate a new ID when replacing one. Resolve the active credential from the authenticated server-side principal, never from an ID supplied in the request body. For custom persistence, implement `TotpReplayStore.accept()` with an atomic compare-and-set that only advances the stored step.

The stateless `verifyTotpCode()` helper remains available for RFC 6238 vector checks and low-level use, but it is deprecated for authentication gates because it does not consume a time step. A reusable server-side pattern is in [`examples/totp-mfa`](../../examples/totp-mfa/README.md). It deliberately requires an authenticated principal, an application-provided rate limiter and credential lookup, and a replay store; it is not a complete login/MFA system.

## Session cookie and in-memory store safety

`serializeCookie()` validates the cookie path and attributes at runtime, rejects CR/LF/semicolon injection, and enforces `Secure; Path=/` for names beginning with `__Host-`. For HTTPS deployments, consider configuring `cookieName: '__Host-axrnet_session'`, `secure: true`, and `path: '/'`. Duplicate cookies with the configured session name are rejected as ambiguous. `MemorySessionStore` clones records on write and read; it remains intended for tests and local development, not multi-process production storage.

Password verifiers reject empty or over-1024-character inputs before invoking expensive PBKDF2/Argon2 work. The current minimum password length is intentionally enforced during hashing, not verification, so legacy credentials remain verifiable and can be upgraded after successful authentication.
