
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

const suffix = randomBytes(5).toString('hex');
const lockName = `axrnet:timeout:${suffix}`;
const migrationId = `pg_timeout_${suffix}`;
const table = `axrnet_pg_timeout_${suffix}`;
const quotedTable = `"${table}"`;

const runnerHolder = new MigrationRunner(db, {
  lockName,
  lockTimeoutSeconds: 5,
});

const runnerImmediate = new MigrationRunner(db, {
  lockName,
  lockTimeoutSeconds: 0,
});

const runnerTimed = new MigrationRunner(db, {
  lockName,
  lockTimeoutSeconds: 1,
});

let migrationTableExisted = false;
let trackingTableChecked = false;
let testTableCreated = false;
let firstUpGate;

let firstTask;
let zeroTask;
let timedTask;

let completed = false;
let upExecutions = 0;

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
  // 1. Verify PostgreSQL.
  const identity = await db.query(`
    SELECT version() AS version,
           current_database() AS database_name,
           current_user AS connected_user
  `);

  assert.match(String(identity.rows[0]?.version), /PostgreSQL/i);
  assert.equal(identity.rows[0]?.database_name, 'axrnet_test');
  assert.equal(identity.rows[0]?.connected_user, 'axrnet_user');

  console.log(`✓ Connected to ${identity.rows[0].version}`);

  // 2. Protect existing migration history.
  migrationTableExisted = await tableExists('axrnet_migrations');
  trackingTableChecked = true;

  // 3. Create a unique table.
  await db.query(`
    CREATE TABLE ${quotedTable} (
      id BIGSERIAL PRIMARY KEY,
      marker VARCHAR(120) NOT NULL
    )
  `);

  testTableCreated = true;

  console.log('✓ Isolated timeout-test table created');

  // 4. Migration that holds the advisory lock.
  const upStarted = deferred();
  firstUpGate = deferred();

  const migration = {
    id: migrationId,
    name: 'PostgreSQL lock timeout integration test',

    async up(tx) {
      upExecutions++;
      upStarted.resolve();

      // Keep the transaction and advisory lock open.
      await firstUpGate.promise;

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

  // 5. Start first runner and wait until it holds the lock.
  firstTask = runnerHolder.migrate([migration]).then(
    value => ({ ok: true, value }),
    error => ({ ok: false, error }),
  );

  await Promise.race([
    upStarted.promise,
    delay(10000).then(() => {
      throw new Error('First migration did not enter up()');
    }),
  ]);

  console.log('✓ First MigrationRunner acquired the lock');

  // 6. Test immediate timeout (zero seconds).
  const zeroStartedAt = Date.now();

  zeroTask = runnerImmediate.migrate([migration]).then(
    value => ({ ok: true, value }),
    error => ({ ok: false, error }),
  );

  const zeroResult = await Promise.race([
    zeroTask,
    delay(2000).then(() => ({ deadline: true })),
  ]);

  const zeroElapsed = Date.now() - zeroStartedAt;

  assert.notEqual(
    zeroResult.deadline,
    true,
    'Immediate lock attempt waited too long',
  );

  assert.equal(zeroResult.ok, false);

  assert.match(
    zeroResult.error.message,
    /immediately/,
  );

  assert.ok(
    zeroElapsed < 1000,
    `Immediate timeout took ${zeroElapsed}ms`,
  );

  console.log(
    `✓ Zero-second timeout rejected immediately (${zeroElapsed}ms)`,
  );

  // 7. Test one-second timeout.
  const timedStartedAt = Date.now();

  timedTask = runnerTimed.migrate([migration]).then(
    value => ({ ok: true, value }),
    error => ({ ok: false, error }),
  );

  const timedResult = await Promise.race([
    timedTask,
    delay(3500).then(() => ({ deadline: true })),
  ]);

  const timedElapsed = Date.now() - timedStartedAt;

  assert.notEqual(
    timedResult.deadline,
    true,
    'One-second lock timeout was not enforced',
  );

  assert.equal(timedResult.ok, false);

  assert.match(
    timedResult.error.message,
    /within 1 seconds/,
  );

  assert.ok(
    timedElapsed >= 700 && timedElapsed < 3000,
    `Unexpected one-second timeout duration: ${timedElapsed}ms`,
  );

  assert.equal(upExecutions, 1);

  console.log(
    `✓ One-second timeout rejected correctly (${timedElapsed}ms)`,
  );

  console.log('✓ Both rejected runners left migration data untouched');

  // 8. Release first runner and let it commit.
  firstUpGate.resolve();
  firstUpGate = undefined;

  const firstResult = await firstTask;

  assert.equal(firstResult.ok, true);
  assert.deepEqual([...firstResult.value], [migrationId]);

  assert.equal(upExecutions, 1);

  console.log('✓ First migration committed successfully');

  // 9. Verify a previously timed-out runner can retry.
  const retry = await runnerTimed.migrate([migration]);

  assert.deepEqual([...retry], []);

  assert.equal(await migrationRecordCount(), 1);

  const data = await db.query(
    `SELECT marker FROM ${quotedTable}`,
  );

  assert.equal(data.rows.length, 1);

  console.log('✓ Timed-out runner recovered and retried successfully');
  console.log('✓ Migration executed exactly once');

  // 10. Verify the pool is still usable.
  const ping = await db.query('SELECT 1 AS ok');

  assert.equal(Number(ping.rows[0]?.ok), 1);

  console.log('✓ Connection pool remains healthy');

  // 11. Rollback.
  const rolledBack = await runnerHolder.rollbackLast([migration]);

  assert.equal(rolledBack, migrationId);
  assert.equal(await migrationRecordCount(), 0);

  const remaining = await db.query(
    `SELECT COUNT(*) AS total FROM ${quotedTable}`,
  );

  assert.equal(Number(remaining.rows[0]?.total), 0);

  console.log('✓ Final migration rollback successful');

  completed = true;

  console.log('\nAXRNET PostgreSQL lock timeout test PASSED.');
} catch (error) {
  console.error('\nAXRNET PostgreSQL lock timeout test FAILED:');
  console.error(error instanceof Error ? error.stack : error);

  process.exitCode = 1;
} finally {
  // Always release a held migration transaction.
  if (firstUpGate) {
    firstUpGate.resolve();
    firstUpGate = undefined;
  }

  // Wait for pending tasks so no test transaction is left running.
  for (const task of [firstTask, zeroTask, timedTask]) {
    if (task) {
      try {
        await task;
      } catch {
        // Task outcomes are checked in the main test body.
      }
    }
  }

  try {
    if (testTableCreated) {
      await db.query(`DROP TABLE IF EXISTS ${quotedTable}`);
      console.log('✓ Temporary timeout-test table removed');
    }

    if (
      trackingTableChecked &&
      await tableExists('axrnet_migrations')
    ) {
      await db.query(
        'DELETE FROM axrnet_migrations WHERE id = $1',
        [migrationId],
      );

      if (!migrationTableExisted) {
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

  if (completed) {
    console.log('✓ Test cleanup completed');
  }
}
