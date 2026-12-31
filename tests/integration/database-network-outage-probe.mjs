import assert from 'node:assert/strict';
import net from 'node:net';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { Database, PostgresAdapter } from '../../packages/database/dist/index.js';
import { Mysql2Adapter } from '../../packages/database-mysql/dist/index.js';

const ENV_FILE = resolve(process.cwd(), '.env.integration');
const DATABASE_NAME = 'axrnet_test';
const CONNECT_TIMEOUT_MS = 1800;
const OUTAGE_HOLD_MS = 2500;
const RECOVERY_TIMEOUT_MS = 20000;

if (existsSync(ENV_FILE) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(ENV_FILE);
}

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function withTimeout(promise, milliseconds, label) {
  let timer;

  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${milliseconds}ms`)),
        milliseconds,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

function assertLoopbackHost(host, label) {
  const normalized = String(host).toLowerCase().replace(/^\[|\]$/g, '');

  assert.ok(
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === 'localhost',
    `${label} must target a loopback address; received ${host}`,
  );
}

function createFaultProxy(targetHost, targetPort) {
  let blocked = false;
  const pairs = new Set();

  const server = net.createServer((client) => {
    client.on('error', () => {});

    if (blocked) {
      client.destroy();
      return;
    }

    const upstream = net.connect({
      host: targetHost,
      port: targetPort,
    });

    upstream.on('error', () => client.destroy());

    const pair = { client, upstream };
    pairs.add(pair);

    const cleanup = () => {
      pairs.delete(pair);

      if (!upstream.destroyed) upstream.destroy();
      if (!client.destroyed) client.destroy();
    };

    client.on('close', cleanup);
    upstream.on('close', cleanup);

    upstream.on('connect', () => {
      if (blocked) {
        cleanup();
        return;
      }

      client.pipe(upstream);
      upstream.pipe(client);
    });
  });

  return {
    async listen() {
      await new Promise((resolvePromise, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolvePromise);
      });

      return server.address().port;
    },

    block() {
      blocked = true;

      for (const pair of [...pairs]) {
        pair.client.destroy();
        pair.upstream.destroy();
      }
    },

    unblock() {
      blocked = false;
    },

    async close() {
      blocked = true;

      for (const pair of [...pairs]) {
        pair.client.destroy();
        pair.upstream.destroy();
      }

      if (server.listening) {
        await new Promise((resolvePromise) => {
          server.close(resolvePromise);
        });
      }
    },
  };
}

function parseMysqlUrl(connectionString) {
  const url = new URL(connectionString);

  assert.equal(
    url.protocol,
    'mysql:',
    'AXRNET_TEST_MYSQL_URL must use mysql://',
  );

  assertLoopbackHost(url.hostname, 'MariaDB URL');

  const database = decodeURIComponent(
    url.pathname.replace(/^\/+/, ''),
  );

  assert.equal(
    database,
    DATABASE_NAME,
    `MariaDB URL must target ${DATABASE_NAME}`,
  );

  return { url, database };
}

function parsePostgresUrl(connectionString) {
  const url = new URL(connectionString);

  assert.ok(
    ['postgres:', 'postgresql:'].includes(url.protocol),
    'PostgreSQL URL must use postgres:// or postgresql://',
  );

  assertLoopbackHost(url.hostname, 'PostgreSQL URL');

  assert.equal(
    decodeURIComponent(url.pathname.replace(/^\/+/, '')),
    DATABASE_NAME,
    `PostgreSQL URL must target ${DATABASE_NAME}`,
  );

  return url;
}

async function createMysqlProvider(connectionString) {
  const { url, database } = parseMysqlUrl(connectionString);

  const proxy = createFaultProxy(
    url.hostname,
    Number(url.port || 3306),
  );

  const proxyPort = await proxy.listen();

  const mysql = await import('mysql2/promise');

  const pool = mysql.createPool({
    host: '127.0.0.1',
    port: proxyPort,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    connectionLimit: 1,
    maxIdle: 1,
    waitForConnections: true,
    queueLimit: 8,
    charset: 'utf8mb4',
    connectTimeout: CONNECT_TIMEOUT_MS,
  });

  return {
    proxy,
    pool,
    db: new Database(new Mysql2Adapter(pool)),
    dialectName: 'MariaDB',
  };
}

async function createPostgresProvider(connectionString) {
  const originalUrl = parsePostgresUrl(connectionString);

  const proxy = createFaultProxy(
    originalUrl.hostname,
    Number(originalUrl.port || 5432),
  );

  const proxyPort = await proxy.listen();

  const pg = await import('pg');

  const proxyUrl = new URL(originalUrl.toString());

  proxyUrl.hostname = '127.0.0.1';
  proxyUrl.port = String(proxyPort);

  // Catch socket errors from both active and idle PostgreSQL clients.
  const pool = new pg.Pool({
    connectionString: proxyUrl.toString(),
    max: 1,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    keepAlive: true,
  });

  // Handle expected errors from idle clients during simulated network outages.
  pool.on('error', (error) => {
    console.log(`[PostgreSQL] Pool reported connection error: ${error.message}`);
  });

  return {
    proxy,
    pool,
    db: new Database(new PostgresAdapter(pool)),
    dialectName: 'PostgreSQL',
  };
}

async function getIdentity(db, dialectName) {
  const sql = dialectName === 'MariaDB'
    ? 'SELECT VERSION() AS version, DATABASE() AS database_name, CONNECTION_ID() AS connection_id'
    : 'SELECT version() AS version, current_database() AS database_name, pg_backend_pid() AS connection_id';

  const result = await db.query(sql);
  const row = result.rows[0];

  assert.equal(row?.database_name, DATABASE_NAME);

  assert.match(
    String(row?.version),
    dialectName === 'MariaDB' ? /MariaDB/i : /PostgreSQL/i,
  );

  return {
    version: String(row.version),
    connectionId: String(row.connection_id),
  };
}

async function waitForRecovery(db, dialectName) {
  const deadline = Date.now() + RECOVERY_TIMEOUT_MS;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const identity = await getIdentity(db, dialectName);

      const health = await db.query('SELECT 1 AS ok');

      assert.equal(Number(health.rows[0]?.ok), 1);

      return identity;
    } catch (error) {
      lastError = error;
      await sleep(300);
    }
  }

  throw new Error(
    `Database pool did not recover within ${RECOVERY_TIMEOUT_MS}ms: ${lastError?.message ?? 'unknown error'}`,
  );
}

async function runProbe({
  dialectName,
  connectionString,
  createProvider,
}) {
  const { proxy, pool, db } = await createProvider(connectionString);

  let cleanupError;

  try {
    const before = await getIdentity(db, dialectName);

    console.log(
      `[${dialectName}] Initial connection OK: ${before.version}; database=${DATABASE_NAME}; connection=${before.connectionId}`,
    );

    let transactionStartedResolve;

    const transactionStarted = new Promise((resolvePromise) => {
      transactionStartedResolve = resolvePromise;
    });

    const longSql = dialectName === 'MariaDB'
      ? 'SELECT SLEEP(12) AS interrupted'
      : 'SELECT pg_sleep(12) AS interrupted';

    const transactionOutcome = db.transaction(async (tx) => {
      const ready = await tx.query('SELECT 1 AS ok');

      assert.equal(Number(ready.rows[0]?.ok), 1);

      transactionStartedResolve();

      await tx.query(longSql);

      return 'unexpected-success';
    }).then(
      (value) => ({ status: 'resolved', value }),
      (error) => ({ status: 'rejected', error }),
    );

    await withTimeout(
      transactionStarted,
      6000,
      `${dialectName} transaction startup`,
    );

    await sleep(350);

    proxy.block();

    console.log(
      `[${dialectName}] Fault injected: active TCP connection dropped through the test-only proxy.`,
    );

    const interrupted = await withTimeout(
      transactionOutcome,
      7000,
      `${dialectName} interrupted transaction`,
    );

    assert.equal(
      interrupted.status,
      'rejected',
      `${dialectName} transaction unexpectedly completed despite the simulated network outage`,
    );

    const blockedProbe = await Promise.race([
      db.query('SELECT 1 AS ok').then(
        () => ({ status: 'resolved' }),
        (error) => ({ status: 'rejected', error }),
      ),

      sleep(5000).then(() => ({ status: 'timeout' })),
    ]);

    assert.equal(
      blockedProbe.status,
      'rejected',
      `${dialectName} accepted a new query while the test network proxy was blocking connections`,
    );

    console.log(
      `[${dialectName}] New connection attempts failed while the proxy was blocking traffic, as expected.`,
    );

    await sleep(OUTAGE_HOLD_MS);

    proxy.unblock();

    console.log(
      `[${dialectName}] Fault removed: proxy traffic restored; waiting for pool recovery.`,
    );

    const after = await waitForRecovery(db, dialectName);

    assert.notEqual(
      after.connectionId,
      before.connectionId,
      `${dialectName} reused the pre-outage server connection instead of establishing a new one`,
    );

    const transactionResult = await db.transaction(async (tx) => {
      const result = await tx.query('SELECT 1 AS ok');
      return Number(result.rows[0]?.ok);
    });

    assert.equal(transactionResult, 1);

    console.log(
      `[${dialectName}] Recovery OK: new server connection=${after.connectionId}; fresh transaction committed.`,
    );

    console.log(
      `[${dialectName}] PASS: interrupted transaction rejected, outage observed, pool recovered.`,
    );
  } finally {
    proxy.unblock();

    try {
      await db.close();
    } catch (error) {
      cleanupError = error;
    }

    try {
      await proxy.close();
    } catch (error) {
      cleanupError ??= error;
    }

    if (cleanupError) throw cleanupError;
  }
}

async function main() {
  const mysqlUrl = process.env.AXRNET_TEST_MYSQL_URL;
  const postgresUrl = process.env.AXRNET_TEST_POSTGRES_URL;

  assert.ok(
    mysqlUrl,
    'AXRNET_TEST_MYSQL_URL is missing from .env.integration',
  );

  assert.ok(
    postgresUrl,
    'AXRNET_TEST_POSTGRES_URL is missing from .env.integration',
  );

  console.log('AXRNET controlled database network-outage probe');

  console.log(
    'Scope: only AXRNET test pools and a temporary loopback TCP proxy; database services are NOT stopped.',
  );

  console.log(
    'Target database for both providers: axrnet_test. No tables or persistent rows are created.',
  );

  await runProbe({
    dialectName: 'MariaDB',
    connectionString: mysqlUrl,
    createProvider: createMysqlProvider,
  });

  await runProbe({
    dialectName: 'PostgreSQL',
    connectionString: postgresUrl,
    createProvider: createPostgresProvider,
  });

  console.log(
    '\nRESULT: both providers recovered after controlled client-network interruption.',
  );

  console.log(
    'NOTE: this does not simulate a full database-server shutdown or host/network outage.',
  );
}

main().catch((error) => {
  console.error('\nDATABASE NETWORK-OUTAGE PROBE FAILED');
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});