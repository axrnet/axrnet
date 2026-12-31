import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { Database, PostgresAdapter } from '../../packages/database/dist/index.js';

export function loadResilienceEnv() {
  const envFile = resolve(process.cwd(), '.env.integration');
  if (existsSync(envFile) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envFile);
  }
}

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolveValue) => {
    resolvePromise = resolveValue;
  });
  return { promise, resolve: resolvePromise };
}

function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function withTimeout(promise, milliseconds, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} exceeded ${milliseconds}ms`)),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function createMysqlPoolConfig(connectionString, maxConnections) {
  const url = new URL(connectionString);
  if (url.protocol !== 'mysql:') {
    throw new Error('AXRNET_TEST_MYSQL_URL must use mysql://.');
  }

  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  if (!database) throw new Error('MySQL URL must include a database name.');

  return {
    host: url.hostname || '127.0.0.1',
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    connectionLimit: maxConnections,
    maxIdle: maxConnections,
    waitForConnections: true,
    queueLimit: 100,
    charset: 'utf8mb4',
    connectTimeout: 10000,
  };
}

async function createProvider({ dialectName, connectionString, maxConnections }) {
  if (dialectName === 'mysql') {
    const mysql = await import('mysql2/promise');
    const { Mysql2Adapter } = await import('../../packages/database-mysql/dist/index.js');
    const pool = mysql.createPool(
      createMysqlPoolConfig(connectionString, maxConnections),
    );
    return { pool, db: new Database(new Mysql2Adapter(pool)) };
  }

  const pg = await import('pg');
  const pool = new pg.Pool({
    connectionString,
    max: maxConnections,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
  });
  return { pool, db: new Database(new PostgresAdapter(pool)) };
}

async function createRecoveryProvider({ dialectName, connectionString }) {
  if (dialectName === 'mysql') {
    const mysql = await import('mysql2/promise');
    const { Mysql2Adapter } = await import('../../packages/database-mysql/dist/index.js');
    const pool = mysql.createPool(createMysqlPoolConfig(connectionString, 1));
    return { pool, db: new Database(new Mysql2Adapter(pool)) };
  }

  const pg = await import('pg');
  const pool = new pg.Pool({
    connectionString,
    max: 1,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
  });
  return { pool, db: new Database(new PostgresAdapter(pool)) };
}

async function verifyIdentity(db, dialectName) {
  const sql = dialectName === 'mysql'
    ? `SELECT VERSION() AS version, DATABASE() AS database_name, CURRENT_USER() AS connected_user`
    : `SELECT version() AS version, current_database() AS database_name, current_user AS connected_user`;

  const result = await db.query(sql);
  const server = result.rows[0];

  assert.equal(server?.database_name, 'axrnet_test');
  assert.match(String(server?.version), dialectName === 'mysql' ? /MariaDB/i : /PostgreSQL/i);

  if (dialectName === 'mysql') {
    assert.match(String(server?.connected_user), /^axrnet_user@/i);
  } else {
    assert.equal(server?.connected_user, 'axrnet_user');
  }

  return server;
}

async function runDeadlockCheck({ db, dialectName, suffix, quote }) {
  const table = `axrnet_it_deadlock_${suffix}`;
  const quotedTable = quote(table);
  const engine = dialectName === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';

  await db.query(`
    CREATE TABLE ${quotedTable} (
      id INTEGER PRIMARY KEY,
      value INTEGER NOT NULL DEFAULT 0
    )${engine}
  `);

  const settledTasks = [];

  try {
    await db.query(
      `INSERT INTO ${quotedTable} (id, value) VALUES ($1, $2), ($3, $4)`,
      [1, 0, 2, 0],
    );

    const bothFirstLocksAcquired = deferred();
    let firstLockCount = 0;

    const noteFirstLock = async () => {
      firstLockCount += 1;
      if (firstLockCount === 2) bothFirstLocksAcquired.resolve();
      await withTimeout(
        bothFirstLocksAcquired.promise,
        10000,
        'both deadlock transactions acquiring their first row lock',
      );
    };

    const worker = (firstId, secondId) => db.transaction(async (tx) => {
      if (dialectName === 'mysql') {
        await tx.query('SET innodb_lock_wait_timeout = 10');
      } else {
        await tx.query("SET LOCAL lock_timeout = '10s'");
      }

      await tx.query(
        `UPDATE ${quotedTable} SET value = value + 1 WHERE id = $1`,
        [firstId],
      );

      await noteFirstLock();

      await tx.query(
        `UPDATE ${quotedTable} SET value = value + 1 WHERE id = $1`,
        [secondId],
      );
    });

    const taskA = worker(1, 2);
    const taskB = worker(2, 1);
    settledTasks.push(taskA, taskB);

    const outcomes = await withTimeout(
      Promise.allSettled([taskA, taskB]),
      20000,
      'database deadlock detection and transaction resolution',
    );

    const rejected = outcomes.filter((item) => item.status === 'rejected');
    const fulfilled = outcomes.filter((item) => item.status === 'fulfilled');

    assert.equal(
      rejected.length,
      1,
      `Expected exactly one deadlock victim; outcomes: ${outcomes.map((item) => item.status).join(', ')}`,
    );
    assert.equal(fulfilled.length, 1, 'The non-victim transaction should commit.');

    const expectedCode = dialectName === 'mysql' ? 'ER_LOCK_DEADLOCK' : '40P01';
    assert.equal(
      rejected[0].reason?.code,
      expectedCode,
      `Expected deadlock SQLSTATE/code ${expectedCode}, received ${rejected[0].reason?.code ?? rejected[0].reason?.message}`,
    );

    const rows = await db.query(
      `SELECT id, value FROM ${quotedTable} ORDER BY id ASC`,
    );

    assert.equal(rows.rows.length, 2);
    assert.equal(Number(rows.rows[0].value), 1);
    assert.equal(Number(rows.rows[1].value), 1);

    return {
      table,
      diagnostic: `one transaction was selected as deadlock victim (${expectedCode}); the other committed`,
    };
  } finally {
    // A failed assertion must not leave either transaction holding a row lock.
    await Promise.allSettled(settledTasks);
    await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
  }
}

async function runDeadlockRetryCheck({ db, dialectName, suffix, quote }) {
  const table = `axrnet_it_deadlock_retry_${suffix}`;
  const quotedTable = quote(table);
  const engine = dialectName === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';

  await db.query(`
    CREATE TABLE ${quotedTable} (
      id INTEGER PRIMARY KEY,
      value INTEGER NOT NULL DEFAULT 0
    )${engine}
  `);

  const settledTasks = [];
  try {
    await db.query(
      `INSERT INTO ${quotedTable} (id, value) VALUES ($1, $2), ($3, $4)`,
      [1, 0, 2, 0],
    );

    const bothFirstLocksAcquired = deferred();
    let firstLockCount = 0;
    let callbackAttempts = 0;

    const noteFirstLock = async () => {
      firstLockCount += 1;
      if (firstLockCount === 2) bothFirstLocksAcquired.resolve();
      await withTimeout(
        bothFirstLocksAcquired.promise,
        10000,
        'both retry transactions acquiring their initial row lock',
      );
    };

    const worker = (firstId, secondId) => db.transactionWithRetry(async (tx) => {
      callbackAttempts += 1;
      if (dialectName === 'mysql') {
        await tx.query('SET innodb_lock_wait_timeout = 10');
      } else {
        await tx.query("SET LOCAL lock_timeout = '10s'");
      }

      await tx.query(
        `UPDATE ${quotedTable} SET value = value + 1 WHERE id = $1`,
        [firstId],
      );
      await noteFirstLock();
      await tx.query(
        `UPDATE ${quotedTable} SET value = value + 1 WHERE id = $1`,
        [secondId],
      );
    }, { maxAttempts: 3, initialDelayMs: 1, maxDelayMs: 10 });

    const taskA = worker(1, 2);
    const taskB = worker(2, 1);
    settledTasks.push(taskA, taskB);

    const outcomes = await withTimeout(
      Promise.allSettled([taskA, taskB]),
      30000,
      'deadlock retry transactions to commit',
    );

    const rejected = outcomes.filter((item) => item.status === 'rejected');
    assert.equal(
      rejected.length,
      0,
      `Expected both deadlock-retried transactions to commit; outcomes: ${outcomes.map((item) => item.status).join(', ')}`,
    );
    assert.ok(callbackAttempts >= 3, 'At least one transaction should have been retried after the induced deadlock.');

    const rows = await db.query(
      `SELECT id, value FROM ${quotedTable} ORDER BY id ASC`,
    );
    assert.equal(rows.rows.length, 2);
    assert.equal(Number(rows.rows[0].value), 2);
    assert.equal(Number(rows.rows[1].value), 2);

    return `${callbackAttempts} transaction callback attempts; both transactions committed after deadlock retry`;
  } finally {
    await Promise.allSettled(settledTasks);
    await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
  }
}

async function runBrokenConnectionReplacement({ dialectName, connectionString }) {
  const { pool, db } = await createRecoveryProvider({ dialectName, connectionString });
  let oldConnectionId;

  try {
    if (dialectName === 'mysql') {
      const connection = await pool.getConnection();
      oldConnectionId = String(connection.threadId);
      assert.equal(typeof connection.destroy, 'function', 'mysql2 connection.destroy() is unavailable');

      // Destroy only this checked-out test connection; do not stop the server.
      connection.destroy();

      const replacement = await db.query(
        'SELECT CONNECTION_ID() AS connection_id',
      );
      const newConnectionId = String(replacement.rows[0]?.connection_id);

      assert.ok(newConnectionId && newConnectionId !== 'undefined');
      assert.notEqual(newConnectionId, oldConnectionId);
    } else {
      const client = await pool.connect();
      const oldResult = await client.query('SELECT pg_backend_pid() AS pid');
      oldConnectionId = String(oldResult.rows[0]?.pid);

      // Passing an error to pg's release() discards this client from the pool.
      client.release(new Error('AXRNET integration test: discard this pooled client'));

      const replacement = await db.query(
        'SELECT pg_backend_pid() AS pid',
      );
      const newConnectionId = String(replacement.rows[0]?.pid);

      assert.ok(newConnectionId && newConnectionId !== 'undefined');
      assert.notEqual(newConnectionId, oldConnectionId);
    }

    const health = await db.query('SELECT 1 AS ok');
    assert.equal(Number(health.rows[0]?.ok), 1);

    return 'the deliberately discarded pooled connection was replaced by a new server connection';
  } finally {
    await db.close();
  }
}

async function runPoolReleaseChecks({ db, pool, dialectName, maxConnections }) {
  let active = 0;
  let maximum = 0;
  const iterations = 60;

  const successfulTransactions = Array.from({ length: iterations }, (_, index) =>
    db.transaction(async (tx) => {
      active += 1;
      maximum = Math.max(maximum, active);
      try {
        const result = await tx.query('SELECT $1 AS value', [index]);
        assert.equal(Number(result.rows[0]?.value), index);
        if (index % 5 === 0) await delay(5);
      } finally {
        active -= 1;
      }
    }),
  );

  await withTimeout(
    Promise.all(successfulTransactions),
    20000,
    '60 successful transactions returning connections to the pool',
  );

  assert.equal(active, 0);
  assert.ok(maximum > 1, 'The pool did not run transactions concurrently.');
  assert.ok(maximum <= maxConnections, 'Active transactions exceeded pool capacity.');

  // Exercise the error path: Database.transaction() must rollback and release
  // its connection even when application code throws.
  for (let index = 0; index < 12; index += 1) {
    await assert.rejects(
      db.transaction(async (tx) => {
        const result = await tx.query('SELECT 1 AS ok');
        assert.equal(Number(result.rows[0]?.ok), 1);
        throw new Error(`intentional transaction callback failure ${index}`);
      }),
      new RegExp(`intentional transaction callback failure ${index}`),
    );
  }

  const postFailureTransactions = Array.from({ length: maxConnections + 3 }, () =>
    db.transaction(async (tx) => {
      const result = await tx.query('SELECT 1 AS ok');
      assert.equal(Number(result.rows[0]?.ok), 1);
    }),
  );

  await withTimeout(
    Promise.all(postFailureTransactions),
    15000,
    'pool reuse after transaction callback failures',
  );

  if (dialectName === 'postgres') {
    assert.equal(pool.waitingCount, 0, 'PostgreSQL pool still has queued waiters.');
    assert.ok(pool.totalCount <= maxConnections, 'PostgreSQL pool exceeded its max size.');
  }

  const health = await db.query('SELECT 1 AS ok');
  assert.equal(Number(health.rows[0]?.ok), 1);

  return {
    completed: iterations,
    failedCallbacks: 12,
    maxActive: maximum,
  };
}

export async function runDatabaseResilience({ t, dialectName, connectionString }) {
  const maxConnections = 5;
  const suffix = randomBytes(5).toString('hex');
  const { pool, db } = await createProvider({
    dialectName,
    connectionString,
    maxConnections,
  });

  try {
    const server = await verifyIdentity(db, dialectName);
    t.diagnostic(`Connected to ${server.version}`);

    const quote = (name) => db.dialect.quoteIdentifier(name);

    const deadlock = await runDeadlockCheck({
      db,
      dialectName,
      suffix,
      quote,
    });
    t.diagnostic(`Deadlock detection passed: ${deadlock.diagnostic}.`);

    const deadlockRetry = await runDeadlockRetryCheck({
      db,
      dialectName,
      suffix,
      quote,
    });
    t.diagnostic(`Deadlock retry passed: ${deadlockRetry}.`);

    const poolResult = await runPoolReleaseChecks({
      db,
      pool,
      dialectName,
      maxConnections,
    });
    t.diagnostic(
      `${poolResult.completed} successful transactions, ${poolResult.failedCallbacks} intentional callback failures, max active ${poolResult.maxActive}/${maxConnections}; pool remained reusable.`,
    );

    const recoveryMessage = await runBrokenConnectionReplacement({
      dialectName,
      connectionString,
    });
    t.diagnostic(`Connection replacement passed: ${recoveryMessage}.`);

    t.diagnostic(
      'Resilience checks completed. Connection replacement tests discard one pooled client deliberately; they do not simulate a full database-server or network outage.',
    );
  } finally {
    await db.close();
  }
}
