import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import mysql from 'mysql2/promise';

import { Database, MigrationRunner } from '../../packages/database/dist/index.js';
import { Mysql2Adapter } from '../../packages/database-mysql/dist/index.js';

if (existsSync('.env.integration') && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile('.env.integration');
}

const connectionUrl = process.env.AXRNET_TEST_MYSQL_URL;
if (!connectionUrl) {
  throw new Error('AXRNET_TEST_MYSQL_URL is missing in .env.integration');
}

const suffix = randomBytes(5).toString('hex');
const migrationId = `concurrency_${suffix}`;
const lockName = `axrnet:smoke:${suffix}`;
const migrationTable = `axrnet_lock_smoke_${suffix}`;
const poolTable = `axrnet_pool_smoke_${suffix}`;
const q = (name) => `\`${name}\``;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function delayCommitPool(pool, delayMs) {
  return {
    query(sql, values) {
      return pool.query(sql, values);
    },
    async getConnection() {
      const connection = await pool.getConnection();
      return {
        query(sql, values) {
          return connection.query(sql, values);
        },
        beginTransaction() {
          return connection.beginTransaction();
        },
        async commit() {
          // Widen the interval between finishing the callback and COMMIT.
          // The migration lock must remain held throughout this delay.
          await pause(delayMs);
          return connection.commit();
        },
        rollback() {
          return connection.rollback();
        },
        release() {
          return connection.release();
        },
        destroy() {
          return connection.destroy();
        },
      };
    },
    end() {
      return pool.end();
    },
  };
}

const rawPoolA = mysql.createPool(connectionUrl);
const rawPoolB = mysql.createPool(connectionUrl);
const dbA = new Database(new Mysql2Adapter(delayCommitPool(rawPoolA, 800)));
const dbB = new Database(new Mysql2Adapter(rawPoolB));

let migrationTableExisted = false;
let migrationTableChecked = false;
let migrationTableMayExist = false;
let migrationScratchMayExist = false;
let poolScratchMayExist = false;
let upCalls = 0;
let startedResolve;
const migrationStarted = new Promise((resolve) => {
  startedResolve = resolve;
});

async function tableExists(db, name) {
  const result = await db.query(
    `SELECT COUNT(*) AS total
       FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_name = $1`,
    [name],
  );
  return Number(result.rows[0]?.total ?? 0) > 0;
}

try {
  const identity = await dbA.query(
    'SELECT VERSION() AS version, DATABASE() AS database_name',
  );
  assert.equal(identity.rows[0]?.database_name, 'axrnet_test');
  console.log(`✓ Connected to ${identity.rows[0].version}`);

  // Do not run a rollback-last test against a database containing real history.
  migrationTableExisted = await tableExists(dbA, 'axrnet_migrations');
  migrationTableChecked = true;
  if (migrationTableExisted) {
    const existing = await dbA.query(
      'SELECT COUNT(*) AS total FROM axrnet_migrations',
    );
    if (Number(existing.rows[0]?.total ?? 0) !== 0) {
      throw new Error(
        'axrnet_migrations contains existing records; test stopped to protect migration history.',
      );
    }
  }

  // Test two independent application instances competing for one migration lock.
  const migration = {
    id: migrationId,
    name: 'AXRNET concurrent migration lock smoke test',
    async up(tx) {
      upCalls += 1;
      startedResolve();
      await pause(250);
      await tx.query(`
        CREATE TABLE ${q(migrationTable)} (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
          marker VARCHAR(80) NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
      migrationScratchMayExist = true;
      await tx.query(
        `INSERT INTO ${q(migrationTable)} (marker) VALUES ($1)`,
        ['applied-once'],
      );
    },
    async down(tx) {
      await tx.query(`DROP TABLE IF EXISTS ${q(migrationTable)}`);
      migrationScratchMayExist = false;
    },
  };

  const runnerA = new MigrationRunner(dbA, {
    lockName,
    lockTimeoutSeconds: 10,
  });
  const runnerB = new MigrationRunner(dbB, {
    lockName,
    lockTimeoutSeconds: 10,
  });

  const firstRunPromise = runnerA.migrate([migration]);
  await migrationStarted;
  await pause(40);
  const secondRunPromise = runnerB.migrate([migration]);

  const concurrentResults = await Promise.allSettled([
    firstRunPromise,
    secondRunPromise,
  ]);

  for (const result of concurrentResults) {
    if (result.status === 'rejected') throw result.reason;
  }

  const firstRuns = concurrentResults[0].value;
  const secondRuns = concurrentResults[1].value;

  assert.equal(firstRuns.length + secondRuns.length, 1);
  assert.equal(upCalls, 1, 'Migration up() must execute exactly once');

  const applied = await runnerA.status([migration]);
  assert.equal(
    applied.applied.filter((entry) => entry.id === migrationId).length,
    1,
  );
  assert.ok(!applied.pending.includes(migrationId));

  console.log('✓ Concurrent MigrationRunner instances serialized');
  console.log('✓ Advisory lock remained held until COMMIT completed');
  console.log('✓ Migration up() executed exactly once');

  const rolledBack = await runnerA.rollbackLast([migration]);
  assert.equal(rolledBack, migrationId);
  assert.equal(await tableExists(dbA, migrationTable), false);
  migrationScratchMayExist = false;
  console.log('✓ Concurrent-test migration rolled back cleanly');

  // Test that a two-connection pool can run independent transactions concurrently.
  await dbB.query(`
    CREATE TABLE ${q(poolTable)} (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      label VARCHAR(80) NOT NULL UNIQUE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  poolScratchMayExist = true;

  const connectionIds = [];
  const committedLabel = `committed_${suffix}`;
  const rolledBackLabel = `rolled_back_${suffix}`;

  const [commitOutcome, rollbackOutcome] = await Promise.allSettled([
    dbB.transaction(async (tx) => {
      const identity = await tx.query(
        'SELECT CONNECTION_ID() AS connection_id',
      );
      connectionIds.push(String(identity.rows[0]?.connection_id));
      await tx.query(
        `INSERT INTO ${q(poolTable)} (label) VALUES ($1)`,
        [committedLabel],
      );
      await pause(250);
      return 'commit-ok';
    }),
    dbB.transaction(async (tx) => {
      const identity = await tx.query(
        'SELECT CONNECTION_ID() AS connection_id',
      );
      connectionIds.push(String(identity.rows[0]?.connection_id));
      await tx.query(
        `INSERT INTO ${q(poolTable)} (label) VALUES ($1)`,
        [rolledBackLabel],
      );
      await pause(100);
      throw new Error('intentional pool rollback check');
    }),
  ]);

  assert.equal(commitOutcome.status, 'fulfilled');
  assert.equal(commitOutcome.value, 'commit-ok');
  assert.equal(rollbackOutcome.status, 'rejected');
  assert.equal(
    rollbackOutcome.reason?.message,
    'intentional pool rollback check',
  );
  assert.equal(connectionIds.length, 2);
  assert.equal(new Set(connectionIds).size, 2, 'Transactions did not use separate connections');

  const committedRows = await dbB.query(
    `SELECT label FROM ${q(poolTable)} WHERE label = $1`,
    [committedLabel],
  );
  const rolledBackRows = await dbB.query(
    `SELECT label FROM ${q(poolTable)} WHERE label = $1`,
    [rolledBackLabel],
  );

  assert.equal(committedRows.rows.length, 1);
  assert.equal(rolledBackRows.rows.length, 0);

  const health = await dbB.query('SELECT 1 AS healthy');
  assert.equal(Number(health.rows[0]?.healthy), 1);

  console.log('✓ Two concurrent transactions used separate pool connections');
  console.log('✓ COMMIT persisted data and ROLLBACK removed its data');
  console.log('✓ Connections returned to the pool and remained usable');

  console.log('\nAXRNET MariaDB concurrency and pool test PASSED.');
} catch (error) {
  console.error('\nAXRNET MariaDB concurrency and pool test FAILED:');
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
} finally {
  try {
    if (poolScratchMayExist) {
      await dbB.query(`DROP TABLE IF EXISTS ${q(poolTable)}`);
      console.log('✓ Temporary pool table removed');
    }
    if (migrationScratchMayExist) {
      await dbA.query(`DROP TABLE IF EXISTS ${q(migrationTable)}`);
      console.log('✓ Temporary migration table removed');
    }
    if (migrationTableChecked) {
      const trackingExists = await tableExists(dbA, 'axrnet_migrations');
      if (trackingExists) {
        await dbA.query(
          'DELETE FROM axrnet_migrations WHERE id = $1',
          [migrationId],
        );
        if (!migrationTableExisted) {
          await dbA.query('DROP TABLE IF EXISTS axrnet_migrations');
          console.log('✓ Temporary migration tracking table removed');
        }
      }
    }
  } catch (cleanupError) {
    console.error(
      'Cleanup warning:',
      cleanupError instanceof Error ? cleanupError.message : cleanupError,
    );
    process.exitCode = 1;
  }

  await Promise.allSettled([dbA.close(), dbB.close()]);
}
