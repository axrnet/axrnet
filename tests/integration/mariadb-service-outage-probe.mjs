import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline/promises';

import {
  Database,
} from '../../packages/database/dist/index.js';

import {
  Mysql2Adapter,
} from '../../packages/database-mysql/dist/index.js';

const DATABASE_NAME = 'axrnet_test';
const DB_HOST = '127.0.0.1';
const DB_PORT = 3306;

const RECOVERY_TIMEOUT_MS = 60000;

const sleep = (ms) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
});

async function ask(message) {
  await rl.question(`\n${message}\n`);
}

function readMysqlUrl() {
  const file = resolve(process.cwd(), '.env.integration');
  const content = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');

  const line = content
    .split(/\r?\n/)
    .find((item) => /^\s*AXRNET_TEST_MYSQL_URL\s*=/.test(item));

  assert.ok(line, 'AXRNET_TEST_MYSQL_URL is missing.');

  let value = line.slice(line.indexOf('=') + 1).trim();

  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }

  return value;
}

function parseMysqlUrl(connectionString) {
  const url = new URL(connectionString);

  assert.equal(url.protocol, 'mysql:');

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();

  assert.ok(
    ['127.0.0.1', 'localhost', '::1'].includes(host),
    'MariaDB must use a loopback address.',
  );

  assert.equal(
    decodeURIComponent(url.pathname.replace(/^\/+/, '')),
    DATABASE_NAME,
  );

  assert.equal(Number(url.port || DB_PORT), DB_PORT);

  return url;
}

function tcpIsOpen() {
  return new Promise((resolvePromise) => {
    const socket = createConnection({
      host: DB_HOST,
      port: DB_PORT,
    });

    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolvePromise(result);
    };

    socket.setTimeout(1000);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

async function waitForPort(expectedOpen, timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await tcpIsOpen() === expectedOpen) {
      return;
    }

    await sleep(400);
  }

  throw new Error(
    `MariaDB port ${DB_PORT} did not become ${
      expectedOpen ? 'available' : 'unavailable'
    } within ${timeoutMs}ms.`,
  );
}

async function waitForTransaction(promise, timeoutMs) {
  return Promise.race([
    promise,
    sleep(timeoutMs).then(() => ({ status: 'timeout' })),
  ]);
}

async function getIdentity(db) {
  const identity = await db.query(`
    SELECT
      VERSION() AS version,
      DATABASE() AS database_name,
      CONNECTION_ID() AS connection_id
  `);

  const row = identity.rows[0];

  assert.equal(row.database_name, DATABASE_NAME);
  assert.match(String(row.version), /MariaDB/i);

  const status = await db.query(
    "SHOW GLOBAL STATUS LIKE 'Uptime'",
  );

  const uptimeRow = status.rows.find((item) =>
    Object.entries(item).some(
      ([key, value]) =>
        key.toLowerCase() === 'variable_name' &&
        String(value).toLowerCase() === 'uptime',
    ),
  );

  const uptimeValue = uptimeRow
    ? Object.entries(uptimeRow).find(
        ([key]) => key.toLowerCase() === 'value',
      )?.[1]
    : undefined;

  assert.ok(
    uptimeValue !== undefined,
    'MariaDB Uptime status was not returned.',
  );

  return {
    version: String(row.version),
    connectionId: String(row.connection_id),
    uptime: Number(uptimeValue),
  };
}

async function waitForRecovery(db) {
  const deadline = Date.now() + RECOVERY_TIMEOUT_MS;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const identity = await getIdentity(db);

      const health = await db.query('SELECT 1 AS ok');

      assert.equal(Number(health.rows[0]?.ok), 1);

      return identity;
    } catch (error) {
      lastError = error;
      await sleep(400);
    }
  }

  throw new Error(
    `MariaDB recovery timed out: ${
      lastError?.message ?? 'unknown error'
    }`,
  );
}

async function main() {
  const url = parseMysqlUrl(readMysqlUrl());

  console.log('AXRNET MariaDB REAL SERVICE-OUTAGE PROBE');
  console.log(`Target database: ${DATABASE_NAME}`);
  console.log('Target: XAMPP MariaDB on 127.0.0.1:3306');
  console.log('No tables or persistent rows will be created.');

  const mysqlModule = await import('mysql2/promise');
  const mysql = mysqlModule.default ?? mysqlModule;

  const pool = mysql.createPool({
    host: DB_HOST,
    port: DB_PORT,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: DATABASE_NAME,
    connectionLimit: 1,
    maxIdle: 1,
    waitForConnections: true,
    queueLimit: 4,
    charset: 'utf8mb4',
    connectTimeout: 3000,
  });

  const db = new Database(new Mysql2Adapter(pool));

  try {
    assert.equal(await tcpIsOpen(), true, 'MariaDB port is unavailable.');

    const before = await getIdentity(db);

    console.log(`[MariaDB] Initial connection OK: ${before.version}`);
    console.log(`[MariaDB] Initial connection ID: ${before.connectionId}`);
    console.log(`[MariaDB] Initial server uptime: ${before.uptime}s`);

    let transactionStartedResolve;

    const transactionStarted = new Promise((resolvePromise) => {
      transactionStartedResolve = resolvePromise;
    });

    const transactionOutcome = db.transaction(async (tx) => {
      const ready = await tx.query('SELECT 1 AS ok');

      assert.equal(Number(ready.rows[0]?.ok), 1);

      transactionStartedResolve();

      console.log('[MariaDB] Long-running transaction is active.');

      await tx.query('SELECT SLEEP(120) AS interrupted');

      return 'unexpected-success';
    }).then(
      (value) => ({ status: 'resolved', value }),
      (error) => ({ status: 'rejected', error }),
    );

    const startup = await waitForTransaction(
      transactionStarted.then(() => ({ status: 'started' })),
      12000,
    );

    assert.equal(
      startup.status,
      'started',
      'Transaction did not start in time.',
    );

    await sleep(1000);

    await ask(
      'In XAMPP Control Panel, click Stop for MySQL/MariaDB. ' +
      'Wait until XAMPP shows Stopped, then press Enter here.',
    );

    await waitForPort(false, 30000);

    console.log('[MariaDB] Port 3306 is offline.');

    const interrupted = await waitForTransaction(
      transactionOutcome,
      20000,
    );

    assert.equal(
      interrupted.status,
      'rejected',
      'Active transaction was not rejected after MariaDB shutdown.',
    );

    console.log(
      `[MariaDB] Interrupted transaction rejected: ${
        interrupted.error.message
      }`,
    );

    const outageQuery = db.query('SELECT 1 AS ok').then(
      () => ({ status: 'resolved' }),
      (error) => ({ status: 'rejected', error }),
    );

    const outageResult = await waitForTransaction(
      outageQuery,
      8000,
    );

    assert.equal(
      outageResult.status,
      'rejected',
      'New database query did not fail while MariaDB was offline.',
    );

    console.log(
      '[MariaDB] New queries rejected while the server was offline.',
    );

    await ask(
      'Now click Start for MySQL/MariaDB in XAMPP. ' +
      'Wait until XAMPP shows Running, then press Enter here.',
    );

    await waitForPort(true, 60000);

    console.log('[MariaDB] Port 3306 is available again.');

    console.log('[MariaDB] Waiting for Pool recovery...');

    const after = await waitForRecovery(db);

    assert.ok(
      after.uptime < before.uptime,
      `MariaDB uptime did not reset: before=${before.uptime}s, after=${after.uptime}s`,
    );

    console.log(
      `[MariaDB] Recovery OK: new connection ID=${after.connectionId}`,
    );

    console.log(
      `[MariaDB] New server uptime: ${after.uptime}s`,
    );

    const transactionResult = await db.transaction(async (tx) => {
      const result = await tx.query('SELECT 1 AS ok');
      return Number(result.rows[0]?.ok);
    });

    assert.equal(transactionResult, 1);

    console.log(
      '[MariaDB] Fresh transaction committed successfully.',
    );

    console.log(
      '\nRESULT: MariaDB recovered after a REAL server shutdown.',
    );
  } finally {
    rl.close();

    if (await tcpIsOpen()) {
      try {
        await db.close();
        console.log('[MariaDB] Test pool closed.');
      } catch (error) {
        console.error(
          '[MariaDB] Pool cleanup error:',
          error?.message ?? error,
        );
      }
    } else {
      console.error(
        '\nIMPORTANT: MariaDB port 3306 is still offline.',
      );
      console.error(
        'Open XAMPP Control Panel and click Start for MySQL/MariaDB.',
      );
    }
  }
}

main().catch((error) => {
  console.error('\nMARIADB SERVICE-OUTAGE PROBE FAILED');
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});