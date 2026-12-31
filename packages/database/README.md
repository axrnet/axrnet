# @axrnet/database

Database primitives, a dialect-aware SQL query builder, migrations and the PostgreSQL adapter used by AXRNET.

## Install PostgreSQL driver

```bash
npm install @axrnet/database pg
```

```ts
import pg from 'pg';
import { Database, PostgresAdapter, query } from '@axrnet/database';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,                       // Per-process connection cap; multiply by app replicas.
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  statement_timeout: 15_000,     // Server-side statement limit.
  query_timeout: 20_000,         // Client-side query wait limit; not a substitute for statement_timeout.
  keepAlive: true,
});

const db = new Database(new PostgresAdapter(pool), {
  maxConcurrentOperations: 8, // Optional application-level backpressure.
  maxQueuedOperations: 64,    // Reject excess work instead of growing an unbounded queue.
});
const result = await query.selectFrom('users', db.dialect)
  .where('active', true)
  .limit(20)
  .execute(db);
```

Choose `max` with the total deployment connection budget in mind: `pool.max × application process count` must fit within the database's connection capacity, leaving room for migrations, administration and other services. `connectionTimeoutMillis` bounds connection establishment; `idleTimeoutMillis` retires unused clients. `statement_timeout` is enforced by PostgreSQL. `query_timeout` bounds the client-side wait, but callers should not assume it cancels server-side work unless the driver/server cancellation path has been verified for the deployed version.

## Transactions

```ts
await db.transaction(async (tx) => {
  await tx.query('UPDATE accounts SET balance = balance - $1 WHERE id = $2', [100, fromId]);
  await tx.query('UPDATE accounts SET balance = balance + $1 WHERE id = $2', [100, toId]);
});
```

The transaction executor becomes inactive when the callback finishes; do not retain it, and await all work before returning from the callback. Queries started by the callback are drained before commit, and any failed transaction query marks the transaction for rollback even if callback code catches that error. Comparison operators and sort directions are runtime-validated, and identifiers are validated by the query builder.

A rejected `COMMIT` is represented by `DatabaseCommitOutcomeUnknownError`. The server may have committed before the client lost the acknowledgement. Do not blindly retry a non-idempotent operation after this error; reconcile its result using an application-level idempotency key or a read-after-error check. The original driver error is available as `error.originalError` and `error.cause`.


## Application-level backpressure

`new Database(adapter, { maxConcurrentOperations, maxQueuedOperations })` can bound operations submitted through one `Database` facade. When all active slots and queued slots are occupied, new work rejects with `DatabaseBackpressureError` (`code === 'DATABASE_BACKPRESSURE'`). If `maxConcurrentOperations` is set and `maxQueuedOperations` is omitted, the queue defaults to ten times the concurrency limit. Defaults remain unbounded for backward compatibility. This limit is per `Database` instance and per application process; it does not replace the driver's own pool size or a deployment-wide connection budget.

## Deadlock and serialization retries

`db.transactionWithRetry(callback, options)` retries only known transaction-abort errors: PostgreSQL SQLSTATE `40P01` (deadlock) and `40001` (serialization failure), or MySQL/MariaDB deadlock (`ER_LOCK_DEADLOCK` / errno `1213`). It uses bounded exponential full-jitter backoff; defaults are three total attempts, a 10 ms initial ceiling and a 250 ms maximum ceiling. The callback can execute multiple times. Keep it limited to database work and make any effects outside the database idempotent. `DatabaseCommitOutcomeUnknownError` is never retried because the server may already have committed.

## Timeout and cancellation boundaries

AXRNET does not currently expose a cross-driver `AbortSignal` query-cancellation contract. A client-side timeout or `Promise.race()` only stops waiting; it must not be treated as proof that a server-side statement stopped. For PostgreSQL, configure server-enforced `statement_timeout`, and consider `lock_timeout` and `idle_in_transaction_session_timeout` according to workload policy. Keep `connectionTimeoutMillis` for connection acquisition. Verify cancellation behavior against the exact driver/server version before relying on it operationally.

## Advisory locks

`Database.withAdvisoryLock(name, timeoutSeconds, callback)` uses transaction-scoped PostgreSQL advisory locks. The lock is released automatically when the transaction commits or rolls back.

## Shutdown

Call `await db.close()` during application shutdown. The `Database` instance stops accepting new work, waits for operations already submitted through that instance to settle, and closes the adapter once. Repeated calls share the same close operation. New operations after shutdown begins reject with `DatabaseClosedError`. Do not await `db.close()` from inside a query or transaction callback managed by the same `Database`, because shutdown waits for that callback to finish.

If the underlying pool shutdown rejects, the `Database` remains closed to new work and subsequent `close()` calls return the same rejection. Treat that as a shutdown failure and log/alert it; do not continue using the instance.

Always bind values as parameters; use least-privilege database users, TLS in transit, explicit connection-pool limits and migration backups. `pg` is an optional peer dependency and is loaded/configured by the application.
