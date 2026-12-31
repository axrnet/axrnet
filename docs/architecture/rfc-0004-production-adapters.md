# RFC 0004 — Durable backend adapters and production integration boundaries

- Status: Implemented foundation in 0.7.0
- Date: 2026-12-11
- Scope: SQL sessions, password hashing, Redis adapters, durable SQL jobs, ORM relations, storage, mail, realtime and migration coordination.

## Goals

1. Provide durable adapters behind stable framework interfaces.
2. Keep external client libraries optional and injected by the application.
3. Support PostgreSQL and MySQL through the common `Database` dialect API.
4. Make delivery, locking and consistency semantics explicit.
5. Test adapters in isolation without claiming live service certification.

## SQL session store

`DatabaseSessionStore` implements `SessionStore` using `@axrnet/database`. It creates `axrnet_sessions` on first use, hashes opaque session tokens before storage, serializes principal and session data as JSON, supports expiry checks and `deleteExpired()`. PostgreSQL uses `ON CONFLICT`; MySQL uses `ON DUPLICATE KEY UPDATE`. `SessionManager.rotate()` creates a new token after resolving and destroying the old one.

The table is created automatically, but cleanup is not scheduled automatically. An application should invoke `deleteExpired()` from a scheduler or maintenance job. Session persistence must be verified against the actual DB driver and schema permissions before production.

## Password hashing

`Pbkdf2PasswordHasher` uses Web Crypto PBKDF2-HMAC-SHA-256, a random salt and a default work factor of 600,000 iterations. Encoded hashes contain the algorithm identifier, work factor, salt and derived key. Verification rejects unsupported formats and uses a constant-time byte comparison.

This release does not bundle Argon2id. The `PasswordHasher` interface is injectable; applications can provide an Argon2id or scrypt implementation. Password hashing policy, login throttling, reset tokens, email verification and MFA require explicit application-level configuration and testing.

## Redis adapters

The Redis adapters accept structural client interfaces rather than importing a Redis library into AXRNET packages:

- `RedisCache`: JSON serialization, TTL and prefix-isolated deletion with `SCAN`. It refuses unsafe `KEYS`/`FLUSHDB` fallbacks.
- `RedisRateLimitStore`: atomic fixed-window increment using a Lua script (`INCR`, `PEXPIRE`, `PTTL`).
- `RedisSchedulerLock`: `SET NX PX` TTL lock. It does not renew or release locks; configure TTL beyond the maximum expected task duration.
- `RedisPubSubRealtimeAdapter`: cross-process event fan-out. Redis Pub/Sub is not durable and this adapter does not provide a browser WebSocket gateway.

The application owns Redis connection lifecycle, TLS, authentication, ACLs, reconnect strategy and operational monitoring.

## Durable SQL queue

`SqlQueueBackend` persists JSON jobs and state in a dialect-specific table. Reservation runs in a transaction with `FOR UPDATE SKIP LOCKED`; each reservation includes a random lease token. Ack, retry and dead-letter transitions require the current token (fencing). Expired reservations become queued again. Handlers must be idempotent because delivery is at-least-once, not exactly-once.

Long-running jobs should call `Queue.extendLease(job)` periodically. The package does not yet include a supervised worker process, concurrency autoscaling, graceful drain protocol, dashboard or metrics exporter. `SKIP LOCKED` requires a supported PostgreSQL release or MySQL 8+ with InnoDB.

## ORM relation loading

The repository can batch-load `belongsTo`, `hasOne`, `hasMany` and `belongsToMany` relation metadata using `whereIn`, avoiding the most common N+1 pattern for one relation level. Model hooks exist for create/update/delete lifecycle points. This is not a complete Active Record or Unit-of-Work implementation: nested relation graphs, identity map, schema inference, polymorphic associations, lazy-loading proxies and complex transaction-aware hooks remain future work.

## Storage

`FileSystemStorageDriver` uses an injected filesystem facade. It normalizes keys and verifies lexical and real-path containment to reduce traversal and symlink escapes. A hostile user who can concurrently mutate the storage root can still create filesystem TOCTOU races. Do not make the storage root writable by untrusted local accounts; applications with stronger threat models should provide no-follow/atomic-open filesystem primitives.

`S3StorageDriver` delegates to an injected S3-compatible facade. It does not bundle AWS SDK v3, signature generation, multipart upload, presigned URLs, lifecycle rules or live S3 tests. Wrap AWS SDK, MinIO or another compatible client and test against the target service.

## Mail

`NodemailerTransport` maps AXRNET `MailMessage` to a supplied Nodemailer transporter. AXRNET validates common message fields and attachment names, but Nodemailer installation, SMTP host/TLS/auth configuration, retries, bounce processing, suppression lists and delivery telemetry remain application responsibilities.

## Migration locks

PostgreSQL uses transaction-scoped advisory locks. MySQL uses `GET_LOCK` and `RELEASE_LOCK` on the transaction's dedicated connection. MySQL DDL may implicitly commit; schema migrations cannot be assumed to be fully transactional or automatically reversible.

## Verification and release boundary

The 0.7.0 suite verifies adapter behavior with fake clients and local temporary filesystem operations. It does not certify real MySQL/PostgreSQL concurrency, Redis failover, SMTP delivery, S3 consistency, production filesystem race resistance or security posture. Those are explicit 0.8/0.9/1.0 release gates.
