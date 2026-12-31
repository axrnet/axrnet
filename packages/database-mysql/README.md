# @axrnet/database-mysql

MySQL 8.0+ and MariaDB adapter for AXRNET. It translates AXRNET positional placeholders into MySQL `?` parameters, handles mysql2 result headers and supplies transaction and advisory-lock support.

```bash
npm install @axrnet/database @axrnet/database-mysql mysql2
```

```ts
import mysql from 'mysql2/promise';
import { Database, DatabaseCommitOutcomeUnknownError } from '@axrnet/database';
import { Mysql2Adapter } from '@axrnet/database-mysql';

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,           // Per-process cap; multiply by app replicas.
  maxIdle: 10,
  idleTimeout: 30_000,
  queueLimit: 100,               // Bound queued acquisitions instead of allowing unbounded growth.
  connectTimeout: 5_000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
});

const db = new Database(new Mysql2Adapter(pool), {
  maxConcurrentOperations: 8, // Optional application-level backpressure.
  maxQueuedOperations: 64,    // Reject excess work instead of growing an unbounded queue.
});
const rows = await db.query('SELECT id, email FROM users WHERE active = $1', [true]);
```

Size `connectionLimit` against the total database connection budget across all application processes and replicas. `connectTimeout` bounds connection establishment; `queueLimit` bounds callers waiting for a pooled connection. Query execution time limits are driver/server-specific and are not currently normalized by the AXRNET `SqlExecutor`; configure and verify statement limits for the exact MySQL or MariaDB version you deploy.


## Application-level backpressure and transaction retries

`new Database(adapter, { maxConcurrentOperations, maxQueuedOperations })` bounds work submitted through one `Database` facade. Excess work rejects with `DatabaseBackpressureError` (`code === 'DATABASE_BACKPRESSURE'`). If a finite concurrency limit is configured without a queue limit, the queue defaults to ten times the concurrency limit. Defaults remain unbounded for backward compatibility. This is a per-process application limit; retain `connectionLimit` and `queueLimit` on the mysql2 pool as separate limits.

`db.transactionWithRetry(callback, options)` retries only MySQL/MariaDB deadlock victims (`ER_LOCK_DEADLOCK` / errno `1213`). The callback may execute more than once, so keep non-database side effects outside it or make them idempotent. `DatabaseCommitOutcomeUnknownError` is never retried because the server may have committed already.

## Timeout and cancellation boundaries

AXRNET does not currently provide a cross-driver `AbortSignal` cancellation guarantee. A client-side timeout does not prove that the server stopped executing a statement. Keep `connectTimeout` and `queueLimit` configured on mysql2. Configure server-side execution limits using the exact MySQL or MariaDB version and verify their scope: MySQL and MariaDB do not have identical statement-timeout behavior. Do not treat `Promise.race()` as query cancellation.

Use InnoDB tables for transactions and row locks. MySQL DDL is not generally transactional; design migrations to be restartable and review destructive migrations before production.

A rejected `COMMIT` is represented by `DatabaseCommitOutcomeUnknownError`, also exported by `@axrnet/database`. The server may have committed before the acknowledgement was lost. Do not blindly retry non-idempotent writes; reconcile using an application-level idempotency key or a read-after-error check. The original driver error is available as `error.originalError` and `error.cause`.

Call `await db.close()` during shutdown. The `Database` instance stops accepting new work, drains operations already submitted through it and then closes the pool once. Do not await `db.close()` from inside a query or transaction callback managed by the same instance.

Install the exact compatible `mysql2` driver in the application. Use a least-privilege account and TLS when the database is not on a trusted local loopback interface.
