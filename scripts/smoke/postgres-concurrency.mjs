
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import pg from 'pg';

import {
  Database,
  PostgresAdapter,
  MigrationRunner,
} from '../../packages/database/dist/index.js';

if (
  existsSync('.env.integration') &&
  typeof process.loadEnvFile === 'function'
) {
  process.loadEnvFile('.env.integration');
}

const connectionString = process.env.AXRNET_TEST_POSTGRES_URL;

if (!connectionString) {
  throw new Error('AXRNET_TEST_POSTGRES_URL is missing.');
}

const pool = new pg.Pool({
  connectionString,
  max: 5,
  connectionTimeoutMillis: 10000,
});

const db = new Database(new PostgresAdapter(pool));

const lockName = 'axrnet:postgres:concurrency-smoke';

const runner1 = new MigrationRunner(db, {
  lockName,
  lockTimeoutSeconds: 5,
});

const runner2 = new MigrationRunner(db, {
  lockName,
  lockTimeoutSeconds: 5,
});

const suffix = randomBytes(5).toString('hex');
const migrationId = `pg_concurrency_${suffix}`;
const table = `axrnet_pg_concurrency_${suffix}`;
const quotedTable = `"${table}"`;

let trackingTableExisted = false;
let trackingTableChecked = false;
let testTableCreated = false;
let testCompleted = false;
let releaseFirstUp;

function deferred() {
  let resolve;

  const promise = new Promise((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(promise, ms, label) {
  let timer;

  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timeout: ${label}`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function tableExists(name) {
  const result = await db.query(
    'SELECT to_regclass($1) IS NOT NULL AS exists',
    [`public.${name}`],
  );

  return result.rows[0]?.exists === true;
}

async function migrationRecordCount() {
  if (!(await tableExists('axrnet_migrations'))) {
    return 0;
  }

  const result = await db.query(
    'SELECT COUNT(*) AS total FROM axrnet_migrations WHERE id = $1',
    [migrationId],
  );

  return Number(result.rows[0]?.total ?? 0);
}

try {
  // 1. Verify PostgreSQL identity.
  const identity = await db.query(`
    SELECT
      version() AS version,
      current_database() AS database_name,
      current_user AS connected_user
  `);

  const server = identity.rows[0];

  assert.match(String(server.version), /PostgreSQL/i);
  assert.equal(server.database_name, 'axrnet_test');
  assert.equal(server.connected_user, 'axrnet_user');

  console.log(`✓ Connected to ${server.version}`);
  console.log(`✓ Database: ${server.database_name}`);

  // 2. Protect existing migration history.
  trackingTableExisted = await tableExists('axrnet_migrations');
  trackingTableChecked = true;

  if (trackingTableExisted) {
    const existing = await db.query(
      'SELECT COUNT(*) AS total FROM axrnet_migrations',
    );

    if (Number(existing.rows[0]?.total ?? 0) !== 0) {
      throw new Error(
        'Existing migrations found. Test stopped to protect migration history.',
      );
    }
  }

  // 3. Create an isolated test table.
  await db.query(`
    CREATE TABLE ${quotedTable} (
      id BIGSERIAL PRIMARY KEY,
      marker VARCHAR(120) NOT NULL
    )
  `);

  testTableCreated = true;

  console.log('✓ Isolated concurrency table created');

  // 4. Prepare a migration that waits inside up().
  const firstUpStarted = deferred();
  const firstUpGate = deferred();

  releaseFirstUp = firstUpGate.resolve;

  let upExecutions = 0;
  let migrationBackendPids = [];

  const migration = {
    id: migrationId,
    name: 'PostgreSQL concurrent advisory lock test',

    async up(tx) {
      upExecutions++;

      const pidResult = await tx.query(
        'SELECT pg_backend_pid() AS pid',
      );

      migrationBackendPids.push(
        Number(pidResult.rows[0].pid),
      );

      if (upExecutions === 1) {
        firstUpStarted.resolve();
        await firstUpGate.promise;
      }

      await tx.query(
        `INSERT INTO ${quotedTable} (marker) VALUES ($1)`,
        [migrationId],
      );
    },

    async down(tx) {
      await tx.query(
        `DELETE FROM ${quotedTable} WHERE marker = $1`,
        [migrationId],
      );
    },
  };

  // 5. Start the first MigrationRunner.
  const firstTask = runner1.migrate([migration]).then(
    value => ({ ok: true, value }),
    error => ({ ok: false, error }),
  );

  await waitFor(
    firstUpStarted.promise,
    10000,
    'first migration up()',
  );

  console.log('✓ First MigrationRunner entered up()');

  // 6. Start the second independent MigrationRunner.
  let secondFinished = false;

  const secondTask = runner2.migrate([migration]).then(
    value => {
      secondFinished = true;
      return { ok: true, value };
    },
    error => {
      secondFinished = true;
      return { ok: false, error };
    },
  );

  await delay(300);

  // Second runner must still be waiting for the transaction-scoped lock.
  const serialized =
    upExecutions === 1 && !secondFinished;

  console.log(
    serialized
      ? '✓ Second MigrationRunner blocked by advisory lock'
      : '✗ Concurrent migration serialization failed',
  );

  // Always release the first migration before waiting for tasks.
  releaseFirstUp();
  releaseFirstUp = undefined;

  const [first, second] = await Promise.all([
    firstTask,
    secondTask,
  ]);

  assert.ok(first.ok, first.error?.stack ?? 'First migration failed');
  assert.ok(second.ok, second.error?.stack ?? 'Second migration failed');

  assert.equal(serialized, true);
  assert.deepEqual([...first.value], [migrationId]);
  assert.deepEqual([...second.value], []);

  assert.equal(upExecutions, 1);

  console.log('✓ Migration up() executed exactly once');
  console.log('✓ Both MigrationRunner instances completed');

  // 7. Verify the result and migration history.
  const data = await db.query(
    `SELECT id, marker FROM ${quotedTable}`,
  );

  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].marker, migrationId);

  assert.equal(await migrationRecordCount(), 1);

  console.log('✓ Exactly one migration record and one data row persisted');

  // 8. Verify transaction-scoped locks are released after completion.
  assert.equal(migrationBackendPids.length, 1);

  console.log(
    `✓ Migration transaction backend PID: ${migrationBackendPids[0]}`,
  );

  // 9. Verify simultaneous transactions use separate connections.
  const bothTransactionsStarted = deferred();
  const bothTransactionsGate = deferred();
  const transactionPids = [];

  const parallelTransactions = Promise.all(
    Array.from({ length: 2 }, () =>
      db.transaction(async (tx) => {
        const result = await tx.query(
          'SELECT pg_backend_pid() AS pid',
        );

        const pid = Number(result.rows[0].pid);

        transactionPids.push(pid);

        if (transactionPids.length === 2) {
          bothTransactionsStarted.resolve();
        }

        await bothTransactionsGate.promise;

        return pid;
      }),
    ),
  );

  await waitFor(
    bothTransactionsStarted.promise,
    10000,
    'two independent PostgreSQL connections',
  );

  bothTransactionsGate.resolve();

  const completedPids = await parallelTransactions;

  assert.equal(completedPids.length, 2);
  assert.notEqual(completedPids[0], completedPids[1]);

  console.log('✓ Two simultaneous transactions used separate connections');

  // 10. Roll back the migration.
  const rolledBack = await runner1.rollbackLast([migration]);

  assert.equal(rolledBack, migrationId);
  assert.equal(await migrationRecordCount(), 0);

  const remaining = await db.query(
    `SELECT COUNT(*) AS total FROM ${quotedTable}`,
  );

  assert.equal(Number(remaining.rows[0].total), 0);

  console.log('✓ Migration ROLLBACK completed');
  console.log('✓ Migration data removed');

  testCompleted = true;

  console.log('\nAXRNET PostgreSQL concurrency test PASSED.');
} catch (error) {
  console.error('\nAXRNET PostgreSQL concurrency test FAILED:');
  console.error(error instanceof Error ? error.stack : error);

  process.exitCode = 1;
} finally {
  // Avoid leaving a migration blocked in the test.
  if (releaseFirstUp) {
    releaseFirstUp();
    releaseFirstUp = undefined;
  }

  try {
    if (testTableCreated) {
      await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
      console.log('✓ Temporary concurrency table removed');
    }

    if (
      trackingTableChecked &&
      await tableExists('axrnet_migrations')
    ) {
      await db.query(
        'DELETE FROM axrnet_migrations WHERE id = $1',
        [migrationId],
      );

      if (!trackingTableExisted) {
        const result = await db.query(
          'SELECT COUNT(*) AS total FROM axrnet_migrations',
        );

        if (Number(result.rows[0]?.total ?? 0) === 0) {
          await db.query(
            'DROP TABLE IF EXISTS axrnet_migrations',
          );

          console.log('✓ Temporary migration tracking table removed');
        }
      }
    }
  } catch (error) {
    console.error('Cleanup warning:', error.message);
    process.exitCode = 1;
  }

  await db.close();

  if (testCompleted) {
    console.log('✓ Test cleanup completed');
  }
}
