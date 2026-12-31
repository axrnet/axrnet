import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Database, DatabaseBackpressureError, DatabaseClosedError, DatabaseCommitOutcomeUnknownError, PostgresAdapter, postgresDialect, mysqlDialect, query } from '../packages/database/dist/index.js';
import { Mysql2Adapter } from '../packages/database-mysql/dist/index.js';
import { startReactNavigation } from '../packages/react/dist/index.js';
import { rateLimit } from '../packages/security/dist/index.js';

test('PostgreSQL transaction destroys its pooled client when ROLLBACK fails', async () => {
  const originalError = new Error('callback failed');
  let releaseArgument;
  let listenerCountAtRelease = -1;

  const client = new EventEmitter();
  client.query = async (sql) => {
    if (sql === 'ROLLBACK') throw new Error('rollback connection failure');
    return { rows: [], rowCount: 0 };
  };
  client.release = (error) => {
    releaseArgument = error;
    listenerCountAtRelease = client.listenerCount('error');
  };

  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
    async end() {},
  };
  const adapter = new PostgresAdapter(pool);

  await assert.rejects(
    adapter.transaction(async () => { throw originalError; }),
    (error) => error === originalError,
  );

  assert.ok(releaseArgument instanceof Error);
  assert.match(releaseArgument.message, /rollback connection failure/);
  assert.equal(listenerCountAtRelease, 0);
  assert.equal(client.listenerCount('error'), 0);
});

test('PostgreSQL transaction handles an active client socket error and discards the client', async () => {
  const socketError = new Error('simulated PostgreSQL socket disconnect');
  let releaseArgument;
  const executed = [];

  const client = new EventEmitter();
  client.query = async (sql) => {
    executed.push(sql);
    if (sql === 'SELECT simulate_disconnect') {
      client.emit('error', socketError);
      throw socketError;
    }
    if (sql === 'ROLLBACK') {
      throw new Error('connection unavailable');
    }
    return { rows: [], rowCount: 0 };
  };
  client.release = (error) => {
    releaseArgument = error;
  };

  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
    async end() {},
  };
  const adapter = new PostgresAdapter(pool);

  await assert.rejects(
    adapter.transaction(async (tx) => {
      await tx.query('SELECT simulate_disconnect');
    }),
    (error) => error === socketError,
  );

  assert.deepEqual(executed, ['BEGIN', 'SELECT simulate_disconnect']);
  assert.equal(releaseArgument, socketError);
  assert.equal(client.listenerCount('error'), 0);
});

test('PostgreSQL adapter reports idle pool errors and removes its listener on close', async () => {
  const pool = new EventEmitter();
  pool.query = async () => ({ rows: [], rowCount: 0 });
  pool.connect = async () => {
    throw new Error('connect should not be called in this test');
  };
  pool.end = async () => {};

  const idleError = new Error('simulated idle PostgreSQL client disconnect');
  const idleClient = { processID: 12345 };
  let reportedError;
  let reportedClient;

  const adapter = new PostgresAdapter(pool, {
    onPoolError(error, client) {
      reportedError = error;
      reportedClient = client;
    },
  });

  assert.equal(pool.listenerCount('error'), 1);
  pool.emit('error', idleError, idleClient);
  assert.equal(reportedError, idleError);
  assert.equal(reportedClient, idleClient);

  await adapter.close();
  assert.equal(pool.listenerCount('error'), 0);
});

test('Query Builder rejects runtime-injected SQL operators and sort directions', () => {
  assert.throws(
    () => query.deleteFrom('users').where('id', 0, '= $1 OR TRUE --'),
    /comparison operator/,
  );
  assert.throws(
    () => query.selectFrom('users').orderBy('id', 'ASC; DROP TABLE users --'),
    /sort direction/,
  );
  assert.throws(
    () => query.updateTable('users', { active: false }).where('id', 1, 'LIKE OR TRUE'),
    /comparison operator/,
  );
  assert.doesNotThrow(() => query.selectFrom('users').where('id', 1, '=').orderBy('id', 'DESC').toSQL());
});

test('PostgreSQL transaction executor rejects queries after transaction completion', async () => {
  const executed = [];
  const client = new EventEmitter();
  client.query = async (sql) => {
    executed.push(sql);
    return { rows: [], rowCount: 0 };
  };
  client.release = () => {};
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
    async end() {},
  };
  const adapter = new PostgresAdapter(pool);
  let captured;
  await adapter.transaction(async (tx) => {
    captured = tx;
    await tx.query('SELECT 1');
  });

  await assert.rejects(
    captured.query('SELECT 2'),
    (error) => error?.name === 'TransactionExecutorClosedError',
  );
  assert.deepEqual(executed, ['BEGIN', 'SELECT 1', 'COMMIT']);
});

test('PostgreSQL transaction rolls back when callback swallows a query failure', async () => {
  const queryError = Object.assign(new Error('statement failed'), { code: '23505' });
  const executed = [];
  const client = new EventEmitter();
  client.query = async (sql) => {
    executed.push(sql);
    if (sql === 'SELECT fail') throw queryError;
    return { rows: [], rowCount: 0 };
  };
  client.release = () => {};
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
    async end() {},
  };
  const adapter = new PostgresAdapter(pool);

  await assert.rejects(adapter.transaction(async (tx) => {
    try { await tx.query('SELECT fail'); } catch { /* intentionally swallowed */ }
  }), (error) => error === queryError);
  assert.deepEqual(executed, ['BEGIN', 'SELECT fail', 'ROLLBACK']);
});

test('PostgreSQL transaction waits for unawaited queries before COMMIT', async () => {
  const executed = [];
  let releaseSlowQuery;
  const slow = new Promise((resolve) => { releaseSlowQuery = resolve; });
  const client = new EventEmitter();
  client.query = async (sql) => {
    executed.push(sql);
    if (sql === 'SELECT slow') await slow;
    return { rows: [], rowCount: 0 };
  };
  client.release = () => {};
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
    async end() {},
  };
  const adapter = new PostgresAdapter(pool);
  let completed = false;
  const transaction = adapter.transaction(async (tx) => {
    void tx.query('SELECT slow');
  }).then(() => { completed = true; });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completed, false);
  assert.equal(executed.includes('COMMIT'), false);
  releaseSlowQuery();
  await transaction;
  assert.equal(executed.at(-1), 'COMMIT');
});

test('PostgreSQL supports transaction-scoped advisory locks', async () => {
  const executed = [];
  const client = new EventEmitter();
  client.query = async (sql, params = []) => {
    executed.push({ sql, params });
    if (sql.includes("current_setting('lock_timeout')")) {
      return { rows: [{ previous_timeout: '0' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  client.release = () => {};
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
    async end() {},
  };
  const adapter = new PostgresAdapter(pool);
  let callbackRan = false;
  await adapter.withAdvisoryLock('axrnet:regression-lock', 5, async (tx) => {
    callbackRan = true;
    await tx.query('SELECT protected_work');
  });

  assert.equal(callbackRan, true);
  assert.ok(executed.some((item) => item.sql.includes('pg_advisory_xact_lock')));
  assert.ok(executed.some((item) => item.sql.includes("set_config('lock_timeout'")));
  assert.equal(executed.at(-1).sql, 'COMMIT');
});

test('Database account-token issuance serializes concurrent writes per subject and purpose', async () => {
  const { DatabaseAccountTokenStore } = await import('../packages/auth/dist/index.js');
  const rows = [];
  let lockTail = Promise.resolve();
  let activeLocks = 0;
  let maxActiveLocks = 0;
  const adapter = {
    dialect: postgresDialect,
    async query(sql) {
      assert.match(sql, /CREATE TABLE IF NOT EXISTS/);
      return { rows: [], rowCount: 0 };
    },
    async transaction(callback) {
      return callback({
        dialect: this.dialect,
        async query() { return { rows: [], rowCount: 0 }; },
      });
    },
    async withAdvisoryLock(name, timeoutSeconds, callback) {
      assert.match(name, /^axrnet:token:[0-9a-f]{8}$/);
      assert.equal(timeoutSeconds, 30);
      const previous = lockTail;
      let unlock;
      lockTail = new Promise((resolve) => { unlock = resolve; });
      await previous;
      activeLocks += 1;
      maxActiveLocks = Math.max(maxActiveLocks, activeLocks);
      const tx = {
        dialect: this.dialect,
        async query(sql, params = []) {
          if (sql.startsWith('DELETE FROM')) {
            for (let index = rows.length - 1; index >= 0; index -= 1) {
              if (rows[index].subjectId === params[0] && rows[index].purpose === params[1]) rows.splice(index, 1);
            }
          } else if (sql.startsWith('INSERT INTO')) {
            rows.push({ tokenHash: params[0], subjectId: params[1], purpose: params[2] });
          }
          return { rows: [], rowCount: 1 };
        },
      };
      try { return await callback(tx); }
      finally { activeLocks -= 1; unlock(); }
    },
    async close() {},
  };

  const database = new Database(adapter);
  const store = new DatabaseAccountTokenStore(database, { table: 'axrnet_test_account_tokens' });
  await Promise.all(Array.from({ length: 16 }, (_, index) => store.issue({
    tokenHash: `hash-${index}`,
    subjectId: 'same-subject',
    purpose: 'password-reset',
    createdAt: index,
    expiresAt: index + 60_000,
  })));

  assert.equal(maxActiveLocks, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subjectId, 'same-subject');
  assert.equal(rows[0].purpose, 'password-reset');
  await database.close();
});

test('ORM Repository can be constructed from a transaction SqlExecutor', async () => {
  const { Repository } = await import('../packages/orm/dist/index.js');
  const calls = [];
  const tx = {
    dialect: postgresDialect,
    async query(sql, params = []) {
      calls.push({ sql, params });
      return { rows: [{ id: 9, name: 'Ada' }], rowCount: 1 };
    },
  };
  const users = new Repository(tx, { table: 'users', primaryKey: 'id' });
  const result = await users.findById(9);
  assert.equal(result.id, 9);
  assert.equal(calls[0].sql, 'SELECT * FROM "users" WHERE "id" = $1 LIMIT 1');
  assert.deepEqual(calls[0].params, [9]);
});

test('MySQL transaction destroys its pooled connection when ROLLBACK fails', async () => {
  const originalError = new Error('callback failed');
  let destroyed = 0;
  let released = 0;
  const connection = {
    async query() { return [[], []]; },
    async beginTransaction() {},
    async commit() {},
    async rollback() { throw new Error('rollback connection failure'); },
    release() { released += 1; },
    destroy() { destroyed += 1; },
  };
  const pool = {
    async query() { return [[], []]; },
    async getConnection() { return connection; },
    async end() {},
  };
  const adapter = new Mysql2Adapter(pool);
  await assert.rejects(
    adapter.transaction(async () => { throw originalError; }),
    (error) => error === originalError,
  );
  assert.equal(destroyed, 1);
  assert.equal(released, 0);
});

test('MySQL transaction executor rejects queries after transaction completion', async () => {
  const executed = [];
  const connection = {
    async query(sql, params = []) { executed.push({ sql, params }); return [[], []]; },
    async beginTransaction() { executed.push({ sql: 'BEGIN' }); },
    async commit() { executed.push({ sql: 'COMMIT' }); },
    async rollback() { executed.push({ sql: 'ROLLBACK' }); },
    release() {},
    destroy() {},
  };
  const pool = {
    async query() { return [[], []]; },
    async getConnection() { return connection; },
    async end() {},
  };
  const adapter = new Mysql2Adapter(pool);
  let captured;
  await adapter.transaction(async (tx) => {
    captured = tx;
    await tx.query('SELECT 1');
  });
  await assert.rejects(
    captured.query('SELECT 2'),
    (error) => error?.name === 'TransactionExecutorClosedError',
  );
  assert.deepEqual(executed.map((item) => item.sql), ['BEGIN', 'SELECT 1', 'COMMIT']);
});

test('MySQL transaction rolls back when callback swallows a query failure', async () => {
  const queryError = Object.assign(new Error('statement failed'), { code: 'ER_DUP_ENTRY' });
  const executed = [];
  const connection = {
    async query(sql, params = []) {
      executed.push(sql);
      if (sql === 'SELECT fail') throw queryError;
      return [[], []];
    },
    async beginTransaction() { executed.push('BEGIN'); },
    async commit() { executed.push('COMMIT'); },
    async rollback() { executed.push('ROLLBACK'); },
    release() {},
    destroy() {},
  };
  const pool = {
    async query() { return [[], []]; },
    async getConnection() { return connection; },
    async end() {},
  };
  const adapter = new Mysql2Adapter(pool);

  await assert.rejects(adapter.transaction(async (tx) => {
    try { await tx.query('SELECT fail'); } catch { /* intentionally swallowed */ }
  }), (error) => error === queryError);
  assert.deepEqual(executed, ['BEGIN', 'SELECT fail', 'ROLLBACK']);
});

test('MySQL advisory-lock transaction destroys its connection when ROLLBACK fails', async () => {
  const originalError = new Error('callback failed');
  let destroyed = 0;
  let released = 0;
  const queried = [];
  const connection = {
    async query(sql) {
      queried.push(sql);
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }], []];
      if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }], []];
      return [[], []];
    },
    async beginTransaction() {},
    async commit() {},
    async rollback() { throw new Error('rollback connection failure'); },
    release() { released += 1; },
    destroy() { destroyed += 1; },
  };
  const pool = {
    async query() { return [[], []]; },
    async getConnection() { return connection; },
    async end() {},
  };
  const adapter = new Mysql2Adapter(pool);
  await assert.rejects(
    adapter.withAdvisoryLock('audit-test-lock', 1, async () => { throw originalError; }),
    (error) => error === originalError,
  );
  assert.equal(queried.some((sql) => sql.includes('RELEASE_LOCK')), false);
  assert.equal(destroyed, 1);
  assert.equal(released, 0);
});

test('React navigation rejects a cross-origin final response URL before parsing HTML', async () => {
  const originalCustomEvent = globalThis.CustomEvent;
  if (typeof globalThis.CustomEvent !== 'function') {
    globalThis.CustomEvent = class extends Event {
      constructor(type, options = {}) { super(type); this.detail = options.detail; }
    };
  }
  try {
    const container = { innerHTML: 'original-content' };
    const documentLike = {
      getElementById(id) { return id === 'axrnet-root' ? container : null; },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true; },
    };
    const location = new URL('https://app.example/');
    location.assign = () => {};
    location.reload = () => {};
    const windowLike = {
      location,
      addEventListener() {},
      removeEventListener() {},
    };
    let parsed = false;
    const controller = startReactNavigation({
      React: {},
      ReactDOMClient: {},
      manifest: { routes: [] },
      loadModule: async () => ({}),
      document: documentLike,
      window: windowLike,
      fetcher: async () => ({
        url: 'https://untrusted.example/redirected-page',
        status: 200,
        headers: { get: () => 'text/html; charset=utf-8' },
        async text() { return '<html></html>'; },
      }),
      parseDocument() { parsed = true; return documentLike; },
    });
    const handled = await controller.navigate('/redirect-source');
    controller.stop();
    assert.equal(handled, false);
    assert.equal(parsed, false);
    assert.equal(container.innerHTML, 'original-content');
  } finally {
    if (originalCustomEvent === undefined) delete globalThis.CustomEvent;
    else globalThis.CustomEvent = originalCustomEvent;
  }
});

test('in-memory rate limiter rejects a zero or invalid maxKeys capacity', () => {
  assert.throws(() => rateLimit({ windowMs: 1000, max: 3, maxKeys: 0 }), /maxKeys/);
  assert.throws(() => rateLimit({ windowMs: 1000, max: 3, maxKeys: -1 }), /maxKeys/);
  assert.throws(() => rateLimit({ windowMs: 1000, max: 3, maxKeys: 1.5 }), /maxKeys/);
});

test('in-memory rate limiter fails closed rather than evicting active counters at capacity', async () => {
  let now = 10_000;
  const middleware = rateLimit({
    windowMs: 1_000,
    max: 1,
    maxKeys: 1,
    now: () => now,
    key: (context) => context.request.headers.get('x-client') ?? 'unknown',
  });
  const invoke = async (key) => {
    const responseHeaders = new Headers();
    return middleware({
      request: new Request('http://localhost/test', { headers: { 'x-client': key } }),
      method: 'GET',
      responseHeaders,
      setHeader(name, value) { responseHeaders.set(name, value); },
    }, async () => new Response('ok', { status: 200 }));
  };

  assert.equal((await invoke('client-A')).status, 200);
  assert.equal((await invoke('client-B')).status, 429);
  assert.equal((await invoke('client-A')).status, 429);
  now += 1_001;
  assert.equal((await invoke('client-B')).status, 200);
});


test('Database close drains in-flight operations, rejects new work and is idempotent', async () => {
  let finishQuery;
  const queryGate = new Promise((resolve) => { finishQuery = resolve; });
  let closeCalls = 0;
  const adapter = {
    dialect: postgresDialect,
    async query() {
      await queryGate;
      return { rows: [], rowCount: 0 };
    },
    async transaction(callback) { return callback({ dialect: postgresDialect, async query() { return { rows: [], rowCount: 0 }; } }); },
    async close() { closeCalls += 1; },
  };
  const database = new Database(adapter);
  const pendingQuery = database.query('SELECT slow');
  await new Promise((resolve) => setImmediate(resolve));

  const firstClose = database.close();
  const secondClose = database.close();
  assert.equal(firstClose, secondClose);
  await assert.rejects(database.query('SELECT too_late'), (error) => error instanceof DatabaseClosedError);
  assert.equal(closeCalls, 0, 'adapter must stay open while an operation is in flight');

  finishQuery();
  await pendingQuery;
  await firstClose;
  await database.close();
  assert.equal(closeCalls, 1);
});

test('Database close remains closed and memoizes a failed adapter shutdown', async () => {
  const closeError = new Error('pool shutdown failed');
  let closeCalls = 0;
  const database = new Database({
    async query() { return { rows: [], rowCount: 0 }; },
    async transaction(callback) { return callback({ async query() { return { rows: [], rowCount: 0 }; } }); },
    async close() { closeCalls += 1; throw closeError; },
  });

  const first = database.close();
  const second = database.close();
  assert.equal(first, second);
  await assert.rejects(first, (error) => error === closeError);
  await assert.rejects(database.query('SELECT 1'), (error) => error instanceof DatabaseClosedError);
  await assert.rejects(database.close(), (error) => error === closeError);
  assert.equal(closeCalls, 1);
});

test('PostgreSQL reports an unknown COMMIT outcome and discards the client without ROLLBACK', async () => {
  const commitError = new Error('connection lost after COMMIT was sent');
  const executed = [];
  let releasedWith;
  const client = new EventEmitter();
  client.query = async (sql) => {
    executed.push(sql);
    if (sql === 'COMMIT') throw commitError;
    return { rows: [], rowCount: 0 };
  };
  client.release = (error) => { releasedWith = error; };
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
    async end() {},
  };
  const adapter = new PostgresAdapter(pool);

  await assert.rejects(adapter.transaction(async (tx) => {
    await tx.query('UPDATE accounts SET balance = balance - 1 WHERE id = 1');
  }), (error) => error instanceof DatabaseCommitOutcomeUnknownError &&
    error.outcome === 'unknown' && error.originalError === commitError);

  assert.deepEqual(executed, ['BEGIN', 'UPDATE accounts SET balance = balance - 1 WHERE id = 1', 'COMMIT']);
  assert.ok(releasedWith instanceof DatabaseCommitOutcomeUnknownError);
  assert.equal(client.listenerCount('error'), 0);
});

test('MySQL reports an unknown COMMIT outcome and destroys the connection without ROLLBACK', async () => {
  const commitError = new Error('PROTOCOL_CONNECTION_LOST during COMMIT');
  const executed = [];
  let rollbackCalls = 0;
  let destroyCalls = 0;
  let releaseCalls = 0;
  const connection = {
    async query(sql, values = []) { executed.push({ sql, values }); return [[], []]; },
    async beginTransaction() { executed.push({ sql: 'BEGIN' }); },
    async commit() { executed.push({ sql: 'COMMIT' }); throw commitError; },
    async rollback() { rollbackCalls += 1; },
    release() { releaseCalls += 1; },
    destroy() { destroyCalls += 1; },
  };
  const pool = {
    async query() { return [[], []]; },
    async getConnection() { return connection; },
    async end() {},
  };
  const adapter = new Mysql2Adapter(pool);

  await assert.rejects(adapter.transaction(async (tx) => {
    await tx.query('UPDATE accounts SET balance = $1 WHERE id = $2', [10, 1]);
  }), (error) => error instanceof DatabaseCommitOutcomeUnknownError &&
    error.outcome === 'unknown' && error.originalError === commitError);

  assert.equal(executed.at(-1).sql, 'COMMIT');
  assert.equal(rollbackCalls, 0);
  assert.equal(destroyCalls, 1);
  assert.equal(releaseCalls, 0);
});

test('MySQL advisory-lock COMMIT ambiguity destroys the connection and relies on server lock cleanup', async () => {
  const commitError = new Error('connection reset during COMMIT');
  const statements = [];
  let rollbackCalls = 0;
  let destroyCalls = 0;
  let releaseCalls = 0;
  const connection = {
    async query(sql, values = []) {
      statements.push({ sql, values });
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }], []];
      return [[], []];
    },
    async beginTransaction() {},
    async commit() { throw commitError; },
    async rollback() { rollbackCalls += 1; },
    release() { releaseCalls += 1; },
    destroy() { destroyCalls += 1; },
  };
  const pool = { async query() { return [[], []]; }, async getConnection() { return connection; }, async end() {} };
  const adapter = new Mysql2Adapter(pool);
  await assert.rejects(adapter.withAdvisoryLock('axrnet:commit-ambiguous', 2, async (tx) => {
    await tx.query('UPDATE accounts SET balance = $1 WHERE id = $2', [10, 1]);
  }), (error) => error instanceof DatabaseCommitOutcomeUnknownError && error.originalError === commitError);
  assert.equal(rollbackCalls, 0);
  assert.equal(destroyCalls, 1);
  assert.equal(releaseCalls, 0);
  assert.equal(statements.some(({ sql }) => sql.includes('RELEASE_LOCK')), false);
});

test('PostgreSQL and MySQL adapter close operations are idempotent', async () => {
  let pgEnds = 0;
  const pgPool = new EventEmitter();
  pgPool.query = async () => ({ rows: [], rowCount: 0 });
  pgPool.connect = async () => { throw new Error('not used'); };
  pgPool.end = async () => { pgEnds += 1; };
  const pgAdapter = new PostgresAdapter(pgPool);
  const pgCloseA = pgAdapter.close();
  const pgCloseB = pgAdapter.close();
  assert.equal(pgCloseA, pgCloseB);
  await Promise.all([pgCloseA, pgCloseB]);
  assert.equal(pgEnds, 1);
  assert.equal(pgPool.listenerCount('error'), 0);

  let mysqlEnds = 0;
  const mysqlPool = {
    async query() { return [[], []]; },
    async getConnection() { throw new Error('not used'); },
    async end() { mysqlEnds += 1; },
  };
  const mysqlAdapter = new Mysql2Adapter(mysqlPool);
  const mysqlCloseA = mysqlAdapter.close();
  const mysqlCloseB = mysqlAdapter.close();
  assert.equal(mysqlCloseA, mysqlCloseB);
  await Promise.all([mysqlCloseA, mysqlCloseB]);
  assert.equal(mysqlEnds, 1);
});


test('Database applies bounded concurrency and drains accepted queued work during close', async () => {
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const started = [];
  let active = 0;
  let maximumActive = 0;
  let closeCalls = 0;

  const adapter = {
    dialect: postgresDialect,
    async query(sql) {
      started.push(sql);
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      try {
        if (sql === 'first') await firstGate;
        return { rows: [], rowCount: 0 };
      } finally {
        active -= 1;
      }
    },
    async transaction(callback) { return callback({ dialect: postgresDialect, query: adapter.query }); },
    async close() { closeCalls += 1; },
  };

  const db = new Database(adapter, {
    maxConcurrentOperations: 1,
    maxQueuedOperations: 1,
  });

  const first = db.query('first');
  await new Promise((resolve) => setImmediate(resolve));
  const second = db.query('second');
  await new Promise((resolve) => setImmediate(resolve));

  await assert.rejects(
    db.query('third'),
    (error) => error instanceof DatabaseBackpressureError &&
      error.code === 'DATABASE_BACKPRESSURE',
  );
  assert.deepEqual(started, ['first']);

  const closing = db.close();
  await assert.rejects(db.query('after-close'), DatabaseClosedError);
  releaseFirst();
  await Promise.all([first, second]);
  await closing;

  assert.deepEqual(started, ['first', 'second']);
  assert.equal(maximumActive, 1);
  assert.equal(closeCalls, 1);
});

test('Database transactionWithRetry retries PostgreSQL deadlocks and serialization failures only', async () => {
  let attempts = 0;
  let callbackCalls = 0;
  const adapter = {
    dialect: postgresDialect,
    async query() { return { rows: [], rowCount: 0 }; },
    async transaction(callback) {
      attempts += 1;
      const value = await callback({
        dialect: postgresDialect,
        async query() { return { rows: [], rowCount: 0 }; },
      });
      if (attempts === 1) {
        const error = new Error('deadlock victim');
        error.code = '40P01';
        throw error;
      }
      return value;
    },
    async close() {},
  };
  const db = new Database(adapter);
  const result = await db.transactionWithRetry(async () => {
    callbackCalls += 1;
    return 'committed';
  }, { maxAttempts: 2, initialDelayMs: 0, maxDelayMs: 0 });

  assert.equal(result, 'committed');
  assert.equal(attempts, 2);
  assert.equal(callbackCalls, 2);
  await db.close();

  for (const code of ['40001', '40P01']) {
    let calls = 0;
    const retryAdapter = {
      dialect: postgresDialect,
      async query() { return { rows: [], rowCount: 0 }; },
      async transaction() {
        calls += 1;
        if (calls === 1) {
          const error = new Error('retryable postgres abort');
          error.code = code;
          throw error;
        }
        return 'ok';
      },
      async close() {},
    };
    const retryDb = new Database(retryAdapter);
    assert.equal(await retryDb.transactionWithRetry(async () => undefined, {
      maxAttempts: 2, initialDelayMs: 0, maxDelayMs: 0,
    }), 'ok');
    assert.equal(calls, 2);
    await retryDb.close();
  }
});

test('Database transactionWithRetry retries MySQL deadlocks but never retries unknown COMMIT outcomes', async () => {
  let mysqlAttempts = 0;
  const mysqlAdapter = {
    dialect: mysqlDialect,
    async query() { return { rows: [], rowCount: 0 }; },
    async transaction(callback) {
      mysqlAttempts += 1;
      const value = await callback({
        dialect: mysqlDialect,
        async query() { return { rows: [], rowCount: 0 }; },
      });
      if (mysqlAttempts === 1) {
        const error = new Error('deadlock victim');
        error.code = 'ER_LOCK_DEADLOCK';
        error.errno = 1213;
        throw error;
      }
      return value;
    },
    async close() {},
  };
  const mysqlDb = new Database(mysqlAdapter);
  assert.equal(await mysqlDb.transactionWithRetry(async () => 'mysql-ok', {
    maxAttempts: 2, initialDelayMs: 0, maxDelayMs: 0,
  }), 'mysql-ok');
  assert.equal(mysqlAttempts, 2);
  await mysqlDb.close();

  let unknownAttempts = 0;
  const unknownError = new DatabaseCommitOutcomeUnknownError(new Error('lost COMMIT acknowledgement'));
  const unknownAdapter = {
    dialect: postgresDialect,
    async query() { return { rows: [], rowCount: 0 }; },
    async transaction() {
      unknownAttempts += 1;
      throw unknownError;
    },
    async close() {},
  };
  const unknownDb = new Database(unknownAdapter);
  await assert.rejects(unknownDb.transactionWithRetry(async () => undefined, {
    maxAttempts: 5, initialDelayMs: 0, maxDelayMs: 0,
  }), (error) => error === unknownError);
  assert.equal(unknownAttempts, 1);
  await unknownDb.close();
});

test('Database validates operation backpressure and transaction retry options', async () => {
  const adapter = {
    dialect: postgresDialect,
    async query() { return { rows: [], rowCount: 0 }; },
    async transaction(callback) { return callback({ dialect: postgresDialect, query: adapter.query }); },
    async close() {},
  };
  assert.throws(() => new Database(adapter, { maxConcurrentOperations: 0 }), /maxConcurrentOperations/);
  assert.throws(() => new Database(adapter, { maxQueuedOperations: -1 }), /maxQueuedOperations/);
  assert.throws(() => new Database(adapter, { maxQueuedOperations: 2 }), /requires maxConcurrentOperations/);

  const db = new Database(adapter);
  await assert.rejects(db.transactionWithRetry(async () => undefined, { maxAttempts: 11 }), /maxAttempts/);
  await assert.rejects(db.transactionWithRetry(async () => undefined, { initialDelayMs: 20, maxDelayMs: 10 }), /maxDelayMs/);
  await db.close();
});
